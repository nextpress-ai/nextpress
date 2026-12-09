import {
	PLUGIN_LIMITS,
	type PluginActionName,
	type PluginFilterName,
	type PluginSiteStatus,
} from "@shared/plugins";
import { scanPluginSource } from "@shared/plugins/ast-scanner";
import { createPluginCircuitBreaker } from "./circuit-breaker";
import { createPluginHostBridge } from "./host-bridge";
import { createPluginSidecar } from "./sidecar-runner";
import { verifyPluginFilesOnDisk } from "./verify-files";
import type {
	PluginHealthSnapshot,
	PluginResourceGateway,
	PluginSidecarHandle,
	PluginStorageAdapter,
	RunnablePluginRecord,
	SitePluginBinding,
} from "./types";

export type PluginRepositoryAdapter = {
	listRunnablePlugins: () => Promise<RunnablePluginRecord[]>;
	listActiveSiteBindings: () => Promise<SitePluginBinding[]>;
	getPluginById: (pluginId: string) => Promise<RunnablePluginRecord | null>;
	getSiteBinding: (params: { pluginId: string; siteId: string }) => Promise<SitePluginBinding | null>;
	updateSiteBindingStatus: (params: {
		pluginId: string;
		siteId: string;
		status: PluginSiteStatus;
		failureCount?: number;
		lastError?: string | null;
	}) => Promise<void>;
	updatePluginLastError: (params: { pluginId: string; lastError: string | null }) => Promise<void>;
};

export type PluginManager = {
	warmupActivePlugins: () => Promise<{ warmed: number; failed: number }>;
	activateForSite: (params: {
		plugin: RunnablePluginRecord;
		siteId: string;
		settings: Record<string, unknown>;
	}) => Promise<{ ok: true } | { ok: false; error: string }>;
	deactivateForSite: (params: { pluginId: string; siteId: string }) => Promise<void>;
	unloadPlugin: (pluginId: string) => Promise<void>;
	updateSiteSettingsCache: (params: {
		pluginId: string;
		siteId: string;
		settings: Record<string, unknown>;
	}) => void;
	dispatchAction: (params: {
		hookName: PluginActionName;
		siteId: string;
		payload: Record<string, unknown>;
	}) => Promise<void>;
	applyFilter: (params: {
		hookName: PluginFilterName;
		siteId: string;
		value: string;
		meta?: Record<string, unknown>;
	}) => Promise<string>;
	getHealth: () => PluginHealthSnapshot[];
	shutdown: () => Promise<void>;
};

type LoadedPluginEntry = {
	plugin: RunnablePluginRecord;
	sidecar: PluginSidecarHandle;
	/** Map of siteId -> validated site settings for sites where this plugin is active. */
	activeSites: Map<string, Record<string, unknown>>;
};

/**
 * Manages persistent warm plugin sidecars, boot-time warmup, per-site activation,
 * async action dispatch, fail-open filter chains, and automatic circuit breaking.
 */
export function createPluginManager({
	repository,
	resources,
	storage,
	wasmCacheDir,
	startupTimeoutMs,
	onEmitEvent,
	fetchImpl,
	lookupImpl,
	logger = console,
}: {
	repository: PluginRepositoryAdapter;
	resources: PluginResourceGateway;
	storage: PluginStorageAdapter;
	wasmCacheDir?: string;
	startupTimeoutMs?: number;
	onEmitEvent?: (params: {
		pluginId: string;
		pluginSlug: string;
		siteId: string;
		eventName: string;
		payload: Record<string, unknown>;
	}) => void;
	fetchImpl?: typeof globalThis.fetch;
	lookupImpl?: (hostname: string) => Promise<string[]>;
	logger?: Pick<Console, "info" | "warn" | "error">;
}): PluginManager {
	const loaded = new Map<string, LoadedPluginEntry>();
	const starting = new Map<string, Promise<{ ok: true; entry: LoadedPluginEntry } | { ok: false; error: string }>>();
	const circuitBreaker = createPluginCircuitBreaker();

	const verifyAndBootSidecar = async (
		plugin: RunnablePluginRecord,
	): Promise<{ ok: true; entry: LoadedPluginEntry } | { ok: false; error: string }> => {
		const existing = loaded.get(plugin.id);
		if (existing) {
			return { ok: true, entry: existing };
		}
		const inflight = starting.get(plugin.id);
		if (inflight) {
			return inflight;
		}

		const bootPromise = (async (): Promise<{ ok: true; entry: LoadedPluginEntry } | { ok: false; error: string }> => {
			// Verify all expected files and SHA-256 integrity on disk on every load.
			const verified = await verifyPluginFilesOnDisk({
				pluginDir: plugin.installPath,
				expectedHash: plugin.contentHash,
				writeCompiledIfMissing: true,
			});
			if (!verified.ok) {
				logger.error("[plugins.manager] Disk verification failed before boot", {
					atFunction: "verifyAndBootSidecar",
					pluginId: plugin.id,
					slug: plugin.slug,
					code: verified.code,
					error: verified.error,
				});
				await repository.updatePluginLastError({ pluginId: plugin.id, lastError: verified.error }).catch(() => undefined);
				return { ok: false, error: verified.error };
			}

			// Re-verify AST security scan on load as defense in depth.
			const scan = scanPluginSource({
				source: verified.entrySource,
				fileName: verified.manifest.entry,
				manifest: verified.manifest,
			});
			if (!scan.passed) {
				const reason = scan.blocks.map((item) => item.message).join("; ");
				logger.error("[plugins.manager] Static security scan blocked plugin load", {
					atFunction: "verifyAndBootSidecar",
					pluginId: plugin.id,
					slug: plugin.slug,
					blocks: scan.blocks,
				});
				await repository.updatePluginLastError({ pluginId: plugin.id, lastError: reason }).catch(() => undefined);
				return { ok: false, error: reason };
			}

			const hostBridge = createPluginHostBridge({
				plugin: { ...plugin, manifest: verified.manifest },
				resources,
				storage,
				onEmitEvent,
				fetchImpl,
				lookupImpl,
				logger,
			});

			const sidecar = createPluginSidecar({
				plugin: { ...plugin, manifest: verified.manifest },
				compiledJsSource: verified.compiledJsSource,
				hostBridge,
				wasmCacheDir,
				startupTimeoutMs,
				logger,
			});

			const started = await sidecar.start();
			if (!started.ok) {
				logger.error("[plugins.manager] Plugin sidecar failed to start", {
					atFunction: "verifyAndBootSidecar",
					pluginId: plugin.id,
					slug: plugin.slug,
					error: started.error,
				});
				await repository.updatePluginLastError({ pluginId: plugin.id, lastError: started.error }).catch(() => undefined);
				return { ok: false, error: started.error };
			}

			const entry: LoadedPluginEntry = {
				plugin: { ...plugin, manifest: verified.manifest },
				sidecar,
				activeSites: new Map(),
			};
			loaded.set(plugin.id, entry);
			await repository.updatePluginLastError({ pluginId: plugin.id, lastError: null }).catch(() => undefined);
			return { ok: true, entry };
		})();

		starting.set(plugin.id, bootPromise);
		try {
			return await bootPromise;
		} finally {
			starting.delete(plugin.id);
		}
	};

	const recordFailureAndMaybeTrip = async ({
		entry,
		siteId,
		error,
	}: {
		entry: LoadedPluginEntry;
		siteId: string;
		error: string;
	}): Promise<void> => {
		const strike = circuitBreaker.recordFailure({ pluginId: entry.plugin.id, siteId });
		if (!strike.tripped) {
			await repository
				.updateSiteBindingStatus({
					pluginId: entry.plugin.id,
					siteId,
					status: "active",
					failureCount: strike.failureCount,
					lastError: error,
				})
				.catch(() => undefined);
			return;
		}

		logger.error("[plugins.manager] Circuit breaker tripped; auto-disabling plugin for site", {
			atFunction: "recordFailureAndMaybeTrip",
			pluginId: entry.plugin.id,
			slug: entry.plugin.slug,
			siteId,
			failureCount: strike.failureCount,
			error,
		});

		entry.activeSites.delete(siteId);
		await repository
			.updateSiteBindingStatus({
				pluginId: entry.plugin.id,
				siteId,
				status: "error_disabled",
				failureCount: strike.failureCount,
				lastError: `Automatically disabled after repeated failures: ${error}`,
			})
			.catch(() => undefined);

		if (entry.activeSites.size === 0) {
			loaded.delete(entry.plugin.id);
			await entry.sidecar.stop();
		}
	};

	return {
		warmupActivePlugins: async () => {
			const [plugins, activeBindings] = await Promise.all([
				repository.listRunnablePlugins(),
				repository.listActiveSiteBindings(),
			]);

			const bindingsByPlugin = new Map<string, SitePluginBinding[]>();
			for (const binding of activeBindings) {
				if (binding.status !== "active") continue;
				const list = bindingsByPlugin.get(binding.pluginId) ?? [];
				list.push(binding);
				bindingsByPlugin.set(binding.pluginId, list);
			}

			const targets = plugins.filter((plugin) => (bindingsByPlugin.get(plugin.id)?.length ?? 0) > 0);
			let warmed = 0;
			let failed = 0;

			// Bounded concurrency (2) prevents CPU spikes during server startup.
			const concurrency = PLUGIN_LIMITS.WARMUP_MAX_CONCURRENCY;
			let cursor = 0;

			const runWorker = async (): Promise<void> => {
				while (cursor < targets.length) {
					const plugin = targets[cursor++];
					if (!plugin) break;
					const bindings = bindingsByPlugin.get(plugin.id) ?? [];
					const booted = await verifyAndBootSidecar(plugin);
					if (!booted.ok) {
						failed += 1;
						for (const binding of bindings) {
							await repository
								.updateSiteBindingStatus({
									pluginId: plugin.id,
									siteId: binding.siteId,
									status: "error_disabled",
									lastError: booted.error,
								})
								.catch(() => undefined);
						}
						continue;
					}

					for (const binding of bindings) {
						booted.entry.activeSites.set(binding.siteId, binding.settings);
					}
					warmed += 1;
				}
			};

			await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => runWorker()));
			return { warmed, failed };
		},

		activateForSite: async ({ plugin, siteId, settings }) => {
			const booted = await verifyAndBootSidecar(plugin);
			if (!booted.ok) {
				return { ok: false, error: booted.error };
			}

			const lifecycle = await booted.entry.sidecar.runLifecycle({
				kind: "onActivate",
				siteId,
				settings,
			});
			if (!lifecycle.ok) {
				if (booted.entry.activeSites.size === 0) {
					loaded.delete(plugin.id);
					await booted.entry.sidecar.stop();
				}
				return { ok: false, error: lifecycle.error };
			}

			circuitBreaker.reset({ pluginId: plugin.id, siteId });
			booted.entry.activeSites.set(siteId, settings);
			return { ok: true };
		},

		deactivateForSite: async ({ pluginId, siteId }) => {
			const entry = loaded.get(pluginId);
			if (!entry) return;

			const settings = entry.activeSites.get(siteId) ?? {};
			entry.activeSites.delete(siteId);
			circuitBreaker.reset({ pluginId, siteId });

			await entry.sidecar.runLifecycle({ kind: "onDeactivate", siteId, settings }).catch(() => undefined);

			if (entry.activeSites.size === 0) {
				loaded.delete(pluginId);
				await entry.sidecar.stop();
			}
		},

		unloadPlugin: async (pluginId) => {
			const entry = loaded.get(pluginId);
			if (!entry) return;
			for (const siteId of entry.activeSites.keys()) {
				circuitBreaker.reset({ pluginId, siteId });
			}
			loaded.delete(pluginId);
			await entry.sidecar.stop();
		},

		updateSiteSettingsCache: ({ pluginId, siteId, settings }) => {
			const entry = loaded.get(pluginId);
			if (entry && entry.activeSites.has(siteId)) {
				entry.activeSites.set(siteId, settings);
			}
		},

		dispatchAction: async ({ hookName, siteId, payload }) => {
			const subscribers = [...loaded.values()].filter(
				(entry) =>
					entry.activeSites.has(siteId) &&
					entry.plugin.manifest.hooks.actions.includes(hookName),
			);

			await Promise.all(
				subscribers.map(async (entry) => {
					const settings = entry.activeSites.get(siteId) ?? {};
					const res = await entry.sidecar.dispatchAction({
						hookName,
						siteId,
						settings,
						payload,
					});
					if (!res.ok) {
						logger.error("[plugins.manager] Action hook failed", {
							atFunction: "dispatchAction",
							pluginId: entry.plugin.id,
							slug: entry.plugin.slug,
							siteId,
							hookName,
							category: res.category,
							error: res.error,
						});
						await recordFailureAndMaybeTrip({ entry, siteId, error: res.error });
					}
				}),
			);
		},

		applyFilter: async ({ hookName, siteId, value, meta }) => {
			const subscribers = [...loaded.values()]
				.filter(
					(entry) =>
						entry.activeSites.has(siteId) &&
						entry.plugin.manifest.hooks.filters.includes(hookName),
				)
				.sort((left, right) => left.plugin.slug.localeCompare(right.plugin.slug));

			let currentValue = value;
			for (const entry of subscribers) {
				const settings = entry.activeSites.get(siteId) ?? {};
				const res = await entry.sidecar.dispatchFilter({
					hookName,
					siteId,
					settings,
					value: currentValue,
					meta,
				});
				if (res.ok && typeof res.value === "string") {
					currentValue = res.value;
				} else if (!res.ok) {
					// Fail-open: never break live page rendering if a filter plugin times out or throws.
					logger.error("[plugins.manager] Filter hook failed (failing open)", {
						atFunction: "applyFilter",
						pluginId: entry.plugin.id,
						slug: entry.plugin.slug,
						siteId,
						hookName,
						category: res.category,
						durationMs: res.durationMs,
						error: res.error,
					});
					await recordFailureAndMaybeTrip({ entry, siteId, error: res.error });
				}
			}

			return currentValue;
		},

		getHealth: () =>
			[...loaded.values()].map((entry) => {
				const stats = entry.sidecar.stats();
				return {
					pluginId: entry.plugin.id,
					slug: entry.plugin.slug,
					runtimeTier: entry.plugin.runtimeTier,
					ready: stats.ready,
					busy: stats.busy,
					queued: stats.queued,
					completed: stats.completed,
					replaced: stats.replaced,
					activeSites: [...entry.activeSites.keys()],
				};
			}),

		shutdown: async () => {
			const entries = [...loaded.values()];
			loaded.clear();
			await Promise.all(entries.map((entry) => entry.sidecar.stop()));
		},
	};
}
