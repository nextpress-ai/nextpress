import fs from "node:fs/promises";
import path from "node:path";
import {
	PLUGIN_LIMITS,
	collectPluginSecretValues,
	validatePluginSettings,
	type PluginAsset,
	type PluginFetchInit,
} from "@shared/plugins";
import { createHostBridgeDataHandlers } from "./host-bridge-resources";
import { createPluginSafeFetch } from "./safe-fetch";
import type {
	PluginResourceGateway,
	PluginRpcRequest,
	PluginRpcResponse,
	PluginStorageAdapter,
	RunnablePluginRecord,
} from "./types";

const ASSET_MIME_BY_EXT: Record<string, { mime: string; isText: boolean }> = {
	".txt": { mime: "text/plain; charset=utf-8", isText: true },
	".md": { mime: "text/markdown; charset=utf-8", isText: true },
	".json": { mime: "application/json; charset=utf-8", isText: true },
	".html": { mime: "text/html; charset=utf-8", isText: true },
	".css": { mime: "text/css; charset=utf-8", isText: true },
	".svg": { mime: "image/svg+xml", isText: true },
	".png": { mime: "image/png", isText: false },
	".jpg": { mime: "image/jpeg", isText: false },
	".jpeg": { mime: "image/jpeg", isText: false },
	".webp": { mime: "image/webp", isText: false },
	".gif": { mime: "image/gif", isText: false },
};

function scrubSecrets(text: string, secrets: readonly string[]): string {
	let output = text;
	for (const secret of secrets) {
		if (secret.length >= 4) {
			output = output.split(secret).join("[REDACTED]");
		}
	}
	return output;
}

export type ActiveInvocationState = {
	invocationId: string;
	siteId: string;
	settings: Record<string, unknown>;
	rpcCount: number;
	fetchCount: number;
	logCount: number;
};

export type PluginHostBridge = {
	handleRpc: (params: {
		request: PluginRpcRequest;
		invocation: ActiveInvocationState;
	}) => Promise<PluginRpcResponse>;
	handleLog: (params: {
		invocation: ActiveInvocationState;
		level: "info" | "warn" | "error";
		message: string;
		data?: Record<string, unknown>;
	}) => void;
};

/**
 * Capability-enforced, site-pinned Host Bridge for a single plugin.
 * Every `nextpress.*` call from an isolate passes through here with zero credentials inside the sandbox.
 */
export function createPluginHostBridge({
	plugin,
	resources,
	storage,
	onEmitEvent,
	fetchImpl,
	lookupImpl,
	logger = console,
}: {
	plugin: RunnablePluginRecord;
	resources: PluginResourceGateway;
	storage: PluginStorageAdapter;
	onEmitEvent?: (params: { pluginId: string; pluginSlug: string; siteId: string; eventName: string; payload: Record<string, unknown> }) => void;
	fetchImpl?: typeof globalThis.fetch;
	lookupImpl?: (hostname: string) => Promise<string[]>;
	logger?: Pick<Console, "info" | "warn" | "error">;
}): PluginHostBridge {
	const declaredAssets = new Set(plugin.manifest.assets);
	const { handleResourceCall, handleStorageCall } = createHostBridgeDataHandlers({
		plugin,
		resources,
		storage,
	});
	const safeFetch = createPluginSafeFetch({
		pluginId: plugin.id,
		capabilities: plugin.grantedCapabilities.network,
		fetchImpl,
		lookupImpl,
	});

	const readPluginAsset = async (assetName: string): Promise<{ ok: true; value: PluginAsset } | { ok: false; error: string; category: string }> => {
		if (!assetName || typeof assetName !== "string") {
			return { ok: false, error: "Asset name is required.", category: "INVALID_INPUT" };
		}
		if (!declaredAssets.has(assetName)) {
			return {
				ok: false,
				error: `Asset "${assetName}" is not listed in manifest.assets.`,
				category: "CAPABILITY_DENIED",
			};
		}

		const assetsRoot = path.resolve(plugin.installPath, "assets");
		const candidate = path.resolve(assetsRoot, assetName);
		if (!candidate.startsWith(`${assetsRoot}${path.sep}`)) {
			return { ok: false, error: "Asset path escapes the plugin assets folder.", category: "CAPABILITY_DENIED" };
		}

		try {
			const stat = await fs.lstat(candidate);
			if (stat.isSymbolicLink() || !stat.isFile()) {
				return { ok: false, error: "Plugin asset must be a regular file.", category: "CAPABILITY_DENIED" };
			}
			if (stat.size > PLUGIN_LIMITS.MAX_ASSETS_TOTAL_BYTES) {
				return { ok: false, error: "Plugin asset exceeds size limit.", category: "BUDGET_EXCEEDED" };
			}
			const realRoot = await fs.realpath(assetsRoot);
			const realCandidate = await fs.realpath(candidate);
			if (!realCandidate.startsWith(`${realRoot}${path.sep}`)) {
				return { ok: false, error: "Asset resolves outside the plugin assets folder.", category: "CAPABILITY_DENIED" };
			}

			const ext = path.extname(assetName).toLowerCase();
			const meta = ASSET_MIME_BY_EXT[ext] ?? { mime: "application/octet-stream", isText: false };
			const buf = await fs.readFile(realCandidate);

			return {
				ok: true,
				value: {
					name: assetName,
					mimeType: meta.mime,
					...(meta.isText ? { text: buf.toString("utf8") } : {}),
					base64: buf.toString("base64"),
					byteSize: buf.byteLength,
				},
			};
		} catch (error) {
			logger.error("[plugins.hostBridge] Failed reading plugin asset", {
				atFunction: "readPluginAsset",
				pluginId: plugin.id,
				slug: plugin.slug,
				assetName,
				error,
			});
			return { ok: false, error: `Could not read asset "${assetName}".`, category: "NOT_FOUND" };
		}
	};

	return {
		handleRpc: async ({ request, invocation }) => {
			invocation.rpcCount += 1;
			if (invocation.rpcCount > PLUGIN_LIMITS.MAX_RPC_CALLS_PER_HOOK) {
				return {
					callId: request.callId,
					ok: false,
					error: `Exceeded maximum ${PLUGIN_LIMITS.MAX_RPC_CALLS_PER_HOOK} host calls per hook invocation.`,
					category: "BUDGET_EXCEEDED",
				};
			}

			const args = request.args && typeof request.args === "object" ? (request.args as Record<string, unknown>) : {};

			try {
				if (request.surface.startsWith("resources.")) {
					const domain = request.surface.slice("resources.".length);
					const res = await handleResourceCall({ domain, method: request.method, args, siteId: invocation.siteId });
					return res.ok
						? { callId: request.callId, ok: true, value: res.value }
						: { callId: request.callId, ok: false, error: res.error, category: res.category };
				}

				if (request.surface === "use" && request.method === "asset") {
					const res = await readPluginAsset(typeof args.asset === "string" ? args.asset : "");
					return res.ok
						? { callId: request.callId, ok: true, value: res.value }
						: { callId: request.callId, ok: false, error: res.error, category: res.category };
				}

				if (request.surface === "use" && request.method === "settings") {
					const validated = validatePluginSettings({
						schemaMap: plugin.manifest.settings,
						values: invocation.settings,
					});
					if (!validated.ok) {
						return {
							callId: request.callId,
							ok: false,
							error: `Invalid saved settings: ${validated.errors.join("; ")}`,
							category: "INVALID_SETTINGS",
						};
					}
					return { callId: request.callId, ok: true, value: validated.values };
				}

				if (request.surface === "storage") {
					const res = await handleStorageCall({ method: request.method, args, siteId: invocation.siteId });
					return res.ok
						? { callId: request.callId, ok: true, value: res.value }
						: { callId: request.callId, ok: false, error: res.error, category: res.category };
				}

				if (request.surface === "events" && request.method === "emit") {
					const rawName = typeof args.name === "string" ? args.name.trim() : "";
					if (!rawName || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(rawName)) {
						return { callId: request.callId, ok: false, error: "Invalid event name.", category: "INVALID_INPUT" };
					}
					const payload = args.payload && typeof args.payload === "object" ? (args.payload as Record<string, unknown>) : {};
					const payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
					if (payloadBytes > PLUGIN_LIMITS.MAX_EVENT_PAYLOAD_BYTES) {
						return { callId: request.callId, ok: false, error: "Event payload exceeds 32 KB limit.", category: "BUDGET_EXCEEDED" };
					}
					const eventName = `plugin.${plugin.slug}.${rawName}`;
					onEmitEvent?.({ pluginId: plugin.id, pluginSlug: plugin.slug, siteId: invocation.siteId, eventName, payload });
					return { callId: request.callId, ok: true, value: { ok: true } };
				}

				if (request.surface === "fetch" && request.method === "request") {
					invocation.fetchCount += 1;
					if (invocation.fetchCount > PLUGIN_LIMITS.MAX_FETCH_PER_HOOK) {
						return {
							callId: request.callId,
							ok: false,
							error: `Exceeded maximum ${PLUGIN_LIMITS.MAX_FETCH_PER_HOOK} network requests per hook.`,
							category: "BUDGET_EXCEEDED",
						};
					}
					const url = typeof args.url === "string" ? args.url : "";
					const init = args.init && typeof args.init === "object" ? (args.init as PluginFetchInit) : undefined;
					const res = await safeFetch({ url, init });
					return res.ok
						? { callId: request.callId, ok: true, value: res.response }
						: { callId: request.callId, ok: false, error: res.error, category: res.category };
				}

				return {
					callId: request.callId,
					ok: false,
					error: `Unsupported host surface "${request.surface}.${request.method}".`,
					category: "INVALID_INPUT",
				};
			} catch (error) {
				logger.error("[plugins.hostBridge] Unhandled RPC error", {
					atFunction: "createPluginHostBridge.handleRpc",
					pluginId: plugin.id,
					slug: plugin.slug,
					siteId: invocation.siteId,
					surface: request.surface,
					method: request.method,
					error,
				});
				return {
					callId: request.callId,
					ok: false,
					error: "Host operation failed unexpectedly.",
					category: "INTERNAL_ERROR",
				};
			}
		},

		handleLog: ({ invocation, level, message, data }) => {
			invocation.logCount += 1;
			if (invocation.logCount > PLUGIN_LIMITS.MAX_LOG_LINES_PER_HOOK) return;

			const secrets = collectPluginSecretValues({
				schemaMap: plugin.manifest.settings,
				values: invocation.settings,
			});
			const safeMsg = scrubSecrets(message, secrets).slice(0, PLUGIN_LIMITS.MAX_LOG_LINE_BYTES);
			const safeData = data ? (JSON.parse(scrubSecrets(JSON.stringify(data), secrets)) as Record<string, unknown>) : undefined;

			const fn = level === "error" ? logger.error : level === "warn" ? logger.warn : logger.info;
			fn(`[plugin:${plugin.slug}] ${safeMsg}`, {
				atFunction: "plugin.log",
				pluginId: plugin.id,
				siteId: invocation.siteId,
				...(safeData ? { data: safeData } : {}),
			});
		},
	};
}
