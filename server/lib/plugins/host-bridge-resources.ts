import { expandApiKeyScopes } from "@shared/api-key-scopes";
import { PLUGIN_LIMITS, type PluginResourceScope } from "@shared/plugins";
import type {
	PluginResourceGateway,
	PluginStorageAdapter,
	RunnablePluginRecord,
} from "./types";

const SENSITIVE_KEYS = new Set(["password", "passwordHash", "secret", "apiKey", "token"]);

/** Recursively removes sensitive credential keys before crossing the sandbox boundary. */
export function stripSensitiveFields(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stripSensitiveFields);
	if (value && typeof value === "object") {
		const clean: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
			if (SENSITIVE_KEYS.has(key)) continue;
			clean[key] = stripSensitiveFields(entry);
		}
		return clean;
	}
	return value;
}

export type BridgeCallOutcome =
	| { ok: true; value: unknown }
	| { ok: false; error: string; category: string };

/**
 * Creates site-pinned, scope-checked handlers for `nextpress.resources.*` and `nextpress.storage.*`.
 */
export function createHostBridgeDataHandlers({
	plugin,
	resources,
	storage,
}: {
	plugin: RunnablePluginRecord;
	resources: PluginResourceGateway;
	storage: PluginStorageAdapter;
}) {
	const expandedScopes = expandApiKeyScopes(plugin.grantedCapabilities.resources);

	const requireScope = (required: PluginResourceScope): { ok: true } | { ok: false; error: string; category: string } => {
		if (expandedScopes.has(required)) return { ok: true };
		return {
			ok: false,
			error: `Plugin "${plugin.slug}" does not have permission "${required}".`,
			category: "CAPABILITY_DENIED",
		};
	};

	const handleResourceCall = async ({
		domain,
		method,
		args,
		siteId,
	}: {
		domain: string;
		method: string;
		args: Record<string, unknown>;
		siteId: string;
	}): Promise<BridgeCallOutcome> => {
		const capKey = `${domain}:${method}`;

		switch (capKey) {
			case "posts:list": {
				const check = requireScope("posts:read");
				if (!check.ok) return check;
				const rows = await resources.posts.list({
					siteId,
					limit: typeof args.limit === "number" ? Math.min(50, Math.max(1, args.limit)) : 20,
					offset: typeof args.offset === "number" ? Math.max(0, args.offset) : 0,
					status: typeof args.status === "string" ? args.status : undefined,
				});
				return { ok: true, value: stripSensitiveFields(rows) };
			}
			case "posts:get": {
				const check = requireScope("posts:read");
				if (!check.ok) return check;
				if (typeof args.id !== "string" || !args.id) {
					return { ok: false, error: "Post id is required.", category: "INVALID_INPUT" };
				}
				const post = await resources.posts.get({ siteId, id: args.id });
				return { ok: true, value: stripSensitiveFields(post) };
			}
			case "posts:update": {
				const check = requireScope("posts:write");
				if (!check.ok) return check;
				if (typeof args.id !== "string" || !args.id || !args.data || typeof args.data !== "object") {
					return { ok: false, error: "Post id and data object are required.", category: "INVALID_INPUT" };
				}
				const updated = await resources.posts.update({
					siteId,
					id: args.id,
					data: args.data as Record<string, unknown>,
				});
				return { ok: true, value: stripSensitiveFields(updated) };
			}
			case "pages:list": {
				const check = requireScope("pages:read");
				if (!check.ok) return check;
				const rows = await resources.pages.list({
					siteId,
					limit: typeof args.limit === "number" ? Math.min(50, Math.max(1, args.limit)) : 20,
					offset: typeof args.offset === "number" ? Math.max(0, args.offset) : 0,
					status: typeof args.status === "string" ? args.status : undefined,
				});
				return { ok: true, value: stripSensitiveFields(rows) };
			}
			case "pages:get": {
				const check = requireScope("pages:read");
				if (!check.ok) return check;
				if (typeof args.id !== "string" || !args.id) {
					return { ok: false, error: "Page id is required.", category: "INVALID_INPUT" };
				}
				const page = await resources.pages.get({ siteId, id: args.id });
				return { ok: true, value: stripSensitiveFields(page) };
			}
			case "pages:update": {
				const check = requireScope("pages:write");
				if (!check.ok) return check;
				if (typeof args.id !== "string" || !args.id || !args.data || typeof args.data !== "object") {
					return { ok: false, error: "Page id and data object are required.", category: "INVALID_INPUT" };
				}
				const updated = await resources.pages.update({
					siteId,
					id: args.id,
					data: args.data as Record<string, unknown>,
				});
				return { ok: true, value: stripSensitiveFields(updated) };
			}
			case "blogs:list": {
				const check = requireScope("blogs:read");
				if (!check.ok) return check;
				const rows = await resources.blogs.list({ siteId });
				return { ok: true, value: stripSensitiveFields(rows) };
			}
			case "blogs:get": {
				const check = requireScope("blogs:read");
				if (!check.ok) return check;
				if (typeof args.id !== "string" || !args.id) {
					return { ok: false, error: "Blog id is required.", category: "INVALID_INPUT" };
				}
				const row = await resources.blogs.get({ siteId, id: args.id });
				return { ok: true, value: stripSensitiveFields(row) };
			}
			case "comments:list": {
				const check = requireScope("comments:read");
				if (!check.ok) return check;
				const rows = await resources.comments.list({
					siteId,
					postId: typeof args.postId === "string" ? args.postId : undefined,
					status: typeof args.status === "string" ? args.status : undefined,
					limit: typeof args.limit === "number" ? Math.min(50, Math.max(1, args.limit)) : 20,
				});
				return { ok: true, value: stripSensitiveFields(rows) };
			}
			case "media:list": {
				const check = requireScope("media:read");
				if (!check.ok) return check;
				const rows = await resources.media.list({
					siteId,
					limit: typeof args.limit === "number" ? Math.min(50, Math.max(1, args.limit)) : 20,
					offset: typeof args.offset === "number" ? Math.max(0, args.offset) : 0,
				});
				return { ok: true, value: stripSensitiveFields(rows) };
			}
			case "media:get": {
				const check = requireScope("media:read");
				if (!check.ok) return check;
				if (typeof args.id !== "string" || !args.id) {
					return { ok: false, error: "Media id is required.", category: "INVALID_INPUT" };
				}
				const row = await resources.media.get({ siteId, id: args.id });
				return { ok: true, value: stripSensitiveFields(row) };
			}
			case "options:get": {
				const check = requireScope("settings:read");
				if (!check.ok) return check;
				if (typeof args.name !== "string" || !args.name) {
					return { ok: false, error: "Option name is required.", category: "INVALID_INPUT" };
				}
				const value = await resources.options.get({ siteId, name: args.name });
				return { ok: true, value };
			}
			case "options:set": {
				const check = requireScope("settings:write");
				if (!check.ok) return check;
				if (typeof args.name !== "string" || !args.name || typeof args.value !== "string") {
					return { ok: false, error: "Option name and string value are required.", category: "INVALID_INPUT" };
				}
				const saved = await resources.options.set({ siteId, name: args.name, value: args.value });
				return { ok: true, value: saved };
			}
			default:
				return { ok: false, error: `Unknown resource method "${capKey}".`, category: "INVALID_INPUT" };
		}
	};

	const handleStorageCall = async ({
		method,
		args,
		siteId,
	}: {
		method: string;
		args: Record<string, unknown>;
		siteId: string;
	}): Promise<BridgeCallOutcome> => {
		switch (method) {
			case "get": {
				if (typeof args.key !== "string" || args.key.length === 0 || args.key.length > PLUGIN_LIMITS.MAX_STORAGE_KEY_LENGTH) {
					return { ok: false, error: "Invalid storage key.", category: "INVALID_INPUT" };
				}
				const value = await storage.get({ pluginId: plugin.id, siteId, key: args.key });
				return { ok: true, value };
			}
			case "set": {
				if (typeof args.key !== "string" || args.key.length === 0 || args.key.length > PLUGIN_LIMITS.MAX_STORAGE_KEY_LENGTH) {
					return { ok: false, error: "Invalid storage key.", category: "INVALID_INPUT" };
				}
				let encoded: string;
				try {
					encoded = JSON.stringify(args.value ?? null);
				} catch {
					return { ok: false, error: "Storage value must be JSON-serializable.", category: "INVALID_INPUT" };
				}
				const byteSize = Buffer.byteLength(encoded, "utf8");
				const existing = await storage.get({ pluginId: plugin.id, siteId, key: args.key });
				const usage = await storage.usage({ pluginId: plugin.id, siteId });
				const existingBytes = existing !== null ? Buffer.byteLength(JSON.stringify(existing), "utf8") : 0;
				const nextKeys = existing !== null ? usage.keyCount : usage.keyCount + 1;
				const nextBytes = usage.totalBytes - existingBytes + byteSize;

				if (nextKeys > PLUGIN_LIMITS.MAX_STORAGE_KEYS) {
					return { ok: false, error: "Plugin storage key limit (100) reached.", category: "BUDGET_EXCEEDED" };
				}
				if (nextBytes > PLUGIN_LIMITS.MAX_STORAGE_BYTES) {
					return { ok: false, error: "Plugin storage byte limit (1 MB) reached.", category: "BUDGET_EXCEEDED" };
				}

				await storage.set({ pluginId: plugin.id, siteId, key: args.key, value: args.value ?? null, byteSize });
				return { ok: true, value: { ok: true } };
			}
			case "delete": {
				if (typeof args.key !== "string" || !args.key) {
					return { ok: false, error: "Invalid storage key.", category: "INVALID_INPUT" };
				}
				const result = await storage.delete({ pluginId: plugin.id, siteId, key: args.key });
				return { ok: true, value: result };
			}
			case "keys": {
				const keys = await storage.keys({ pluginId: plugin.id, siteId });
				return { ok: true, value: keys };
			}
			default:
				return { ok: false, error: `Unknown storage method "${method}".`, category: "INVALID_INPUT" };
		}
	};

	return { handleResourceCall, handleStorageCall };
}
