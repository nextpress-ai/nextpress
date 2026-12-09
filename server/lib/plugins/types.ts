import type {
	PluginActionName,
	PluginFilterName,
	PluginGrantedCapabilities,
	PluginManifest,
	PluginRuntimeTier,
	PluginSiteStatus,
} from "@shared/plugins";

/** Verified, runnable plugin metadata passed into the runtime manager. */
export type RunnablePluginRecord = {
	id: string;
	slug: string;
	version: string;
	runtimeTier: PluginRuntimeTier;
	installPath: string;
	entryFilePath: string;
	contentHash: string;
	manifest: PluginManifest;
	grantedCapabilities: PluginGrantedCapabilities;
};

/** Per-site activation and validated settings record. */
export type SitePluginBinding = {
	siteId: string;
	pluginId: string;
	status: PluginSiteStatus;
	settings: Record<string, unknown>;
	failureCount: number;
	lastError: string | null;
};

/** Host persistence callbacks injected into the Plugin Runtime Manager. */
export type PluginStorageAdapter = {
	get: (params: { pluginId: string; siteId: string; key: string }) => Promise<unknown | null>;
	set: (params: {
		pluginId: string;
		siteId: string;
		key: string;
		value: unknown;
		byteSize: number;
	}) => Promise<{ ok: true }>;
	delete: (params: { pluginId: string; siteId: string; key: string }) => Promise<{ deleted: boolean }>;
	keys: (params: { pluginId: string; siteId: string }) => Promise<string[]>;
	usage: (params: { pluginId: string; siteId: string }) => Promise<{ keyCount: number; totalBytes: number }>;
};

/** Site-scoped content & options adapter wired to Nextpress models. */
export type PluginResourceGateway = {
	posts: {
		list: (params: { siteId: string; limit?: number; offset?: number; status?: string }) => Promise<Record<string, unknown>[]>;
		get: (params: { siteId: string; id: string }) => Promise<Record<string, unknown> | null>;
		update: (params: { siteId: string; id: string; data: Record<string, unknown> }) => Promise<Record<string, unknown>>;
	};
	pages: {
		list: (params: { siteId: string; limit?: number; offset?: number; status?: string }) => Promise<Record<string, unknown>[]>;
		get: (params: { siteId: string; id: string }) => Promise<Record<string, unknown> | null>;
		update: (params: { siteId: string; id: string; data: Record<string, unknown> }) => Promise<Record<string, unknown>>;
	};
	blogs: {
		list: (params: { siteId: string }) => Promise<Record<string, unknown>[]>;
		get: (params: { siteId: string; id: string }) => Promise<Record<string, unknown> | null>;
	};
	comments: {
		list: (params: { siteId: string; postId?: string; status?: string; limit?: number }) => Promise<Record<string, unknown>[]>;
	};
	media: {
		list: (params: { siteId: string; limit?: number; offset?: number }) => Promise<Record<string, unknown>[]>;
		get: (params: { siteId: string; id: string }) => Promise<Record<string, unknown> | null>;
	};
	options: {
		get: (params: { siteId: string; name: string }) => Promise<string | null>;
		set: (params: { siteId: string; name: string; value: string }) => Promise<{ name: string; value: string }>;
	};
};

export type PluginDispatchResult<T = unknown> =
	| { ok: true; value: T; durationMs: number }
	| { ok: false; error: string; category: string; timedOut?: boolean; durationMs: number };

export type PluginRpcRequest = {
	invocationId: string;
	callId: string;
	surface: string;
	method: string;
	args?: unknown;
};

export type PluginRpcResponse =
	| { callId: string; ok: true; value: unknown }
	| { callId: string; ok: false; error: string; category: string };

export type PluginSidecarStats = {
	ready: boolean;
	busy: boolean;
	queued: number;
	completed: number;
	replaced: number;
	tier: PluginRuntimeTier;
};

export type PluginSidecarHandle = {
	start: () => Promise<{ ok: true } | { ok: false; error: string }>;
	runLifecycle: (params: {
		kind: "onActivate" | "onDeactivate";
		siteId: string;
		settings: Record<string, unknown>;
	}) => Promise<PluginDispatchResult<void>>;
	dispatchAction: (params: {
		hookName: PluginActionName;
		siteId: string;
		settings: Record<string, unknown>;
		payload: Record<string, unknown>;
	}) => Promise<PluginDispatchResult<void>>;
	dispatchFilter: (params: {
		hookName: PluginFilterName;
		siteId: string;
		settings: Record<string, unknown>;
		value: string;
		meta?: Record<string, unknown>;
	}) => Promise<PluginDispatchResult<string>>;
	stats: () => PluginSidecarStats;
	stop: () => Promise<void>;
};

export type PluginHealthSnapshot = {
	pluginId: string;
	slug: string;
	runtimeTier: PluginRuntimeTier;
	ready: boolean;
	busy: boolean;
	queued: number;
	completed: number;
	replaced: number;
	activeSites: string[];
};
