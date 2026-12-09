import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createIsolate, createSupervisor, type Supervisor, type Vm, type Wasm, type ActorRef } from "@nilejs/future";
import { PLUGIN_LIMITS, type PluginActionName, type PluginFilterName } from "@shared/plugins";
import { buildPluginBootstrapSource } from "./bootstrap-shim";
import type { ActiveInvocationState, PluginHostBridge } from "./host-bridge";
import { refreshLocalWasmRegistryCache } from "./wasm-cache";
import type {
	PluginDispatchResult,
	PluginRpcRequest,
	PluginSidecarHandle,
	RunnablePluginRecord,
} from "./types";

type UnderlyingHandle =
	| { tier: "wasm"; instance: Wasm }
	| { tier: "vm"; instance: Vm }
	| { tier: "worker"; supervisor: Supervisor; instance: ActorRef };

type QueuedJob = {
	kind: "lifecycle" | "action" | "filter";
	hookName: string;
	siteId: string;
	settings: Record<string, unknown>;
	args: Record<string, unknown>;
	timeoutMs: number;
	resolve: (result: PluginDispatchResult<unknown>) => void;
};

/**
 * Persistent `@nilejs/future` sidecar runner for a single plugin across WASM, VM, or Worker tiers.
 * Maintains a bounded FIFO dispatch queue (32), lets `np.rpc.res` pass straight to the active isolate
 * without deadlocking, kills hung isolates on timeout, and auto-replaces crashed/rotated slots.
 */
export function createPluginSidecar({
	plugin,
	compiledJsSource,
	hostBridge,
	wasmCacheDir = path.resolve(process.cwd(), ".cache/future-wasm"),
	startupTimeoutMs = 60_000,
	logger = console,
}: {
	plugin: RunnablePluginRecord;
	compiledJsSource: string;
	hostBridge: PluginHostBridge;
	wasmCacheDir?: string;
	startupTimeoutMs?: number;
	logger?: Pick<Console, "info" | "warn" | "error">;
}): PluginSidecarHandle {
	let handle: UnderlyingHandle | null = null;
	let tempBootDir: string | null = null;
	let tempBootFile: string | null = null;
	let ready = false;
	let stopped = false;
	let busy = false;
	let completed = 0;
	let replaced = 0;
	let jobsSinceSpawn = 0;
	let activeInvocation: ActiveInvocationState | null = null;
	let activeSettler: ((res: PluginDispatchResult<unknown>) => void) | null = null;
	const queue: QueuedJob[] = [];

	const ensureBootFile = async (): Promise<string> => {
		if (tempBootFile) return tempBootFile;
		tempBootDir = await fs.mkdtemp(path.join(os.tmpdir(), `np-plugin-${plugin.slug}-`));
		tempBootFile = path.join(tempBootDir, "_boot.mjs");
		const bootSource = buildPluginBootstrapSource({
			pluginJsSource: compiledJsSource,
			pluginSlug: plugin.slug,
		});
		await fs.writeFile(tempBootFile, bootSource, "utf8");
		return tempBootFile;
	};

	const sendToHandle = (msg: string, data?: unknown): void => {
		if (!handle) return;
		handle.instance.receive(msg, data);
	};

	const stopUnderlying = async (target: UnderlyingHandle | null): Promise<void> => {
		if (!target) return;
		try {
			if (target.tier === "worker") {
				await target.instance.stop();
				await target.supervisor.shutdown();
			} else {
				await target.instance.stop();
			}
		} catch (error) {
			logger.error("[plugins.sidecar] Error stopping isolate handle", {
				atFunction: "createPluginSidecar.stopUnderlying",
				pluginId: plugin.id,
				slug: plugin.slug,
				error,
			});
		}
	};

	const spawnUnderlying = async (): Promise<{ ok: true } | { ok: false; error: string }> => {
		if (stopped) {
			return { ok: false, error: "Plugin sidecar has been stopped." };
		}

		const bootPath = await ensureBootFile();
		let nextHandle: UnderlyingHandle;

		if (plugin.runtimeTier === "wasm") {
			await refreshLocalWasmRegistryCache(wasmCacheDir);
			const instance = createIsolate(
				{ file: bootPath },
				{
					type: "wasm",
					runtime: "js",
					permissions: { network: false, fs: false, env: {} },
					cache: wasmCacheDir,
					maxFrameBytes: PLUGIN_LIMITS.MAX_FRAME_BYTES,
					startupTimeoutMs,
				},
			);
			nextHandle = { tier: "wasm", instance };
		} else if (plugin.runtimeTier === "vm") {
			const instance = createIsolate({ file: bootPath }, { type: "vm" });
			nextHandle = { tier: "vm", instance };
		} else {
			const supervisor = createSupervisor({
				resourceLimits: {
					maxOldGenerationSizeMb: PLUGIN_LIMITS.VM_WORKER_MEMORY_MB,
				},
			});
			const instance = supervisor.spawn(
				{ file: bootPath },
				{
					name: `plugin-${plugin.slug}`,
				},
			);
			nextHandle = { tier: "worker", supervisor, instance };
		}

		const started = await new Promise<{ ok: true } | { ok: false; error: string }>((resolve) => {
			let settled = false;
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				resolve({ ok: false, error: `Plugin "${plugin.slug}" did not become ready in time.` });
			}, startupTimeoutMs);

			const onStart = () => {
				nextHandle.instance.receive("np.init", {
					pluginSlug: plugin.slug,
					declaredActions: plugin.manifest.hooks.actions,
					declaredFilters: plugin.manifest.hooks.filters,
				});
			};

			nextHandle.instance.on("start", onStart);
			nextHandle.instance.on("error", (ev) => {
				const errText = "error" in ev && typeof ev.error === "string" ? ev.error : "Plugin isolate crashed on startup.";
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					resolve({ ok: false, error: errText });
				} else if (activeSettler) {
					const fail = activeSettler;
					activeSettler = null;
					fail({ ok: false, error: errText, category: "ISOLATE_ERROR", durationMs: 0 });
				}
			});

			nextHandle.instance.on("msg", (m) => {
				if (m.msg === "np.ready" && !settled) {
					settled = true;
					clearTimeout(timer);
					const payload = m.data as { ok?: boolean; error?: string } | undefined;
					if (payload?.ok) {
						resolve({ ok: true });
					} else {
						resolve({ ok: false, error: payload?.error ?? "Plugin initialization failed." });
					}
					return;
				}

				if (m.msg === "np.log") {
					const logPayload = m.data as {
						invocationId?: string;
						level?: "info" | "warn" | "error";
						message?: string;
						data?: Record<string, unknown>;
					};
					if (activeInvocation && (!logPayload.invocationId || logPayload.invocationId === activeInvocation.invocationId)) {
						hostBridge.handleLog({
							invocation: activeInvocation,
							level: logPayload.level ?? "info",
							message: logPayload.message ?? "",
							data: logPayload.data,
						});
					}
					return;
				}

				if (m.msg === "np.rpc") {
					const req = m.data as PluginRpcRequest;
					if (!activeInvocation || req.invocationId !== activeInvocation.invocationId) {
						return;
					}
					const invocationSnapshot = activeInvocation;
					void hostBridge
						.handleRpc({ request: req, invocation: invocationSnapshot })
						.then((rpcRes) => {
							if (handle === nextHandle && !stopped) {
								nextHandle.instance.receive("np.rpc.res", rpcRes);
							}
						});
					return;
				}

				if (m.msg === "np.dispatch.res") {
					const res = m.data as { invocationId: string; ok: boolean; value?: unknown; error?: string };
					if (!activeInvocation || res.invocationId !== activeInvocation.invocationId || !activeSettler) {
						return;
					}
					const done = activeSettler;
					activeSettler = null;
					if (res.ok) {
						done({ ok: true, value: res.value, durationMs: 0 });
					} else {
						done({ ok: false, error: res.error ?? "Plugin handler failed.", category: "PLUGIN_ERROR", durationMs: 0 });
					}
				}
			});

			nextHandle.instance.on("exit", (ev) => {
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					const reason = ev && typeof ev === "object" && "reason" in ev ? String(ev.reason) : "exited";
					resolve({ ok: false, error: `Plugin isolate exited before startup completed (${reason}).` });
					return;
				}
				if (handle === nextHandle) {
					ready = false;
					if (activeSettler) {
						const fail = activeSettler;
						activeSettler = null;
						fail({ ok: false, error: "Plugin isolate exited unexpectedly.", category: "ISOLATE_EXITED", durationMs: 0 });
					}
				}
			});

			// Worker actors may emit start synchronously or shortly after spawn; send np.init once start fires.
		});

		if (!started.ok) {
			await stopUnderlying(nextHandle);
			return started;
		}

		handle = nextHandle;
		ready = true;
		jobsSinceSpawn = 0;
		return { ok: true };
	};

	const replaceSidecar = async (): Promise<void> => {
		const previous = handle;
		handle = null;
		ready = false;
		replaced += 1;
		await stopUnderlying(previous);
		if (!stopped) {
			const restarted = await spawnUnderlying();
			if (!restarted.ok) {
				logger.error("[plugins.sidecar] Replacement sidecar failed to start", {
					atFunction: "createPluginSidecar.replaceSidecar",
					pluginId: plugin.id,
					slug: plugin.slug,
					error: restarted.error,
				});
			}
		}
	};

	const drainQueue = (): void => {
		if (stopped || busy || queue.length === 0) return;
		const job = queue.shift();
		if (!job) return;
		void executeJob(job);
	};

	const executeJob = async (job: QueuedJob): Promise<void> => {
		busy = true;
		const startedAt = performance.now();

		try {
			if (!ready || !handle) {
				const booted = await spawnUnderlying();
				if (!booted.ok) {
					job.resolve({
						ok: false,
						error: booted.error,
						category: "STARTUP_FAILED",
						durationMs: Math.round(performance.now() - startedAt),
					});
					return;
				}
			}

			const invocationId = `inv_${crypto.randomUUID()}`;
			activeInvocation = {
				invocationId,
				siteId: job.siteId,
				settings: job.settings,
				rpcCount: 0,
				fetchCount: 0,
				logCount: 0,
			};

			const rawResult = await new Promise<PluginDispatchResult<unknown>>((resolve) => {
				let finished = false;
				const timer = setTimeout(() => {
					if (finished) return;
					finished = true;
					activeSettler = null;
					resolve({
						ok: false,
						error: `Plugin "${plugin.slug}" timed out after ${job.timeoutMs} ms.`,
						category: "SEND_TIMEOUT",
						timedOut: true,
						durationMs: Math.round(performance.now() - startedAt),
					});
				}, job.timeoutMs);

				activeSettler = (res) => {
					if (finished) return;
					finished = true;
					clearTimeout(timer);
					resolve({
						...res,
						durationMs: Math.round(performance.now() - startedAt),
					});
				};

				sendToHandle("np.dispatch", {
					invocationId,
					kind: job.kind,
					hookName: job.hookName,
					args: job.args,
				});
			});

			activeInvocation = null;
			activeSettler = null;

			if (rawResult.ok) {
				completed += 1;
				jobsSinceSpawn += 1;
			}

			const needsReplace =
				(!rawResult.ok &&
					(rawResult.timedOut === true ||
						rawResult.category === "ISOLATE_ERROR" ||
						rawResult.category === "ISOLATE_EXITED")) ||
				jobsSinceSpawn >= PLUGIN_LIMITS.POOL_RECYCLE_AFTER;

			job.resolve(rawResult);

			if (needsReplace && !stopped) {
				await replaceSidecar();
			}
		} finally {
			busy = false;
			drainQueue();
		}
	};

	const enqueue = <T>(job: Omit<QueuedJob, "resolve">): Promise<PluginDispatchResult<T>> => {
		if (stopped) {
			return Promise.resolve({
				ok: false,
				error: "Plugin sidecar is stopped.",
				category: "ISOLATE_CLOSED",
				durationMs: 0,
			});
		}
		if (queue.length >= PLUGIN_LIMITS.POOL_MAX_QUEUE) {
			return Promise.resolve({
				ok: false,
				error: `Plugin "${plugin.slug}" queue is full (${PLUGIN_LIMITS.POOL_MAX_QUEUE} pending items).`,
				category: "POOL_EXHAUSTED",
				durationMs: 0,
			});
		}

		return new Promise<PluginDispatchResult<T>>((resolve) => {
			queue.push({
				...job,
				resolve: resolve as (result: PluginDispatchResult<unknown>) => void,
			});
			drainQueue();
		});
	};

	return {
		start: async () => {
			if (ready && handle) return { ok: true };
			return spawnUnderlying();
		},

		runLifecycle: ({ kind, siteId, settings }) =>
			enqueue<void>({
				kind: "lifecycle",
				hookName: kind,
				siteId,
				settings,
				args: {},
				timeoutMs: PLUGIN_LIMITS.LIFECYCLE_TIMEOUT_MS,
			}),

		dispatchAction: ({ hookName, siteId, settings, payload }) =>
			enqueue<void>({
				kind: "action",
				hookName: hookName as PluginActionName,
				siteId,
				settings,
				args: { payload },
				timeoutMs: PLUGIN_LIMITS.ACTION_TIMEOUT_MS,
			}),

		dispatchFilter: ({ hookName, siteId, settings, value, meta }) =>
			enqueue<string>({
				kind: "filter",
				hookName: hookName as PluginFilterName,
				siteId,
				settings,
				args: { value, meta: meta ?? {} },
				timeoutMs: PLUGIN_LIMITS.FILTER_TIMEOUT_MS,
			}),

		stats: () => ({
			ready,
			busy,
			queued: queue.length,
			completed,
			replaced,
			tier: plugin.runtimeTier,
		}),

		stop: async () => {
			stopped = true;
			ready = false;
			while (queue.length > 0) {
				const pending = queue.shift();
				pending?.resolve({
					ok: false,
					error: "Plugin sidecar stopped.",
					category: "ISOLATE_CLOSED",
					durationMs: 0,
				});
			}
			const current = handle;
			handle = null;
			await stopUnderlying(current);
			if (tempBootDir) {
				const dirToClean = tempBootDir;
				tempBootDir = null;
				tempBootFile = null;
				await fs.rm(dirToClean, { recursive: true, force: true }).catch(() => undefined);
			}
		},
	};
}
