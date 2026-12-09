import type { ApiKeyScopeId } from "../api-key-scopes";
import type { PluginRunsWhen } from "../plugin-record";

/** Where an installed plugin package originated. */
export type PluginSource = "marketplace" | "github_direct" | "builtin";

/** Isolation runtime tier enforced by `@nilejs/future`. */
export type PluginRuntimeTier = "wasm" | "vm" | "worker";

/** Per-site activation state for an installed plugin. */
export type PluginSiteStatus = "inactive" | "active" | "error_disabled";

/** Resource scopes a plugin may request in `manifest.json`. */
export const PLUGIN_ALLOWED_RESOURCE_SCOPES = [
	"posts:read",
	"posts:write",
	"pages:read",
	"pages:write",
	"blogs:read",
	"blogs:write",
	"comments:read",
	"comments:write",
	"media:read",
	"media:write",
	"templates:read",
	"templates:write",
	"settings:read",
	"settings:write",
] as const satisfies readonly ApiKeyScopeId[];

export type PluginResourceScope = (typeof PLUGIN_ALLOWED_RESOURCE_SCOPES)[number];

/** Server-side action events a plugin may subscribe to. */
export const PLUGIN_ALLOWED_ACTIONS = [
	"post.saved",
	"post.published",
	"post.deleted",
	"page.saved",
	"page.published",
	"page.deleted",
	"comment.created",
	"comment.approved",
	"media.uploaded",
	"form.submitted",
] as const;

export type PluginActionName = (typeof PLUGIN_ALLOWED_ACTIONS)[number];

/** Server-side filter hooks a plugin may transform values on. */
export const PLUGIN_ALLOWED_FILTERS = [
	"content.render",
	"post.before_save",
	"page.head_html",
] as const;

export type PluginFilterName = (typeof PLUGIN_ALLOWED_FILTERS)[number];

/** Declarative settings field definitions allowed in `manifest.json`. */
export type PluginSettingsStringField = {
	type: "string";
	label: string;
	description?: string;
	default?: string;
	required?: boolean;
	min?: number;
	max?: number;
	pattern?: string;
};

export type PluginSettingsNumberField = {
	type: "number";
	label: string;
	description?: string;
	default?: number;
	required?: boolean;
	min?: number;
	max?: number;
	integer?: boolean;
};

export type PluginSettingsBooleanField = {
	type: "boolean";
	label: string;
	description?: string;
	default?: boolean;
	required?: boolean;
};

export type PluginSettingsEnumField = {
	type: "enum";
	label: string;
	description?: string;
	options: [string, ...string[]];
	default?: string;
	required?: boolean;
};

export type PluginSettingsUrlField = {
	type: "url";
	label: string;
	description?: string;
	default?: string;
	required?: boolean;
};

export type PluginSettingsSecretField = {
	type: "secret";
	label: string;
	description?: string;
	required?: boolean;
	min?: number;
	max?: number;
};

export type PluginSettingsField =
	| PluginSettingsStringField
	| PluginSettingsNumberField
	| PluginSettingsBooleanField
	| PluginSettingsEnumField
	| PluginSettingsUrlField
	| PluginSettingsSecretField;

export type PluginSettingsSchemaMap = Record<string, PluginSettingsField>;

export type PluginResourceRequest = {
	scope: PluginResourceScope;
	reason: string;
};

export type PluginNetworkCapability = {
	enabled: boolean;
	domains: string[];
	reason: string;
};

export type PluginFsCapability = {
	enabled: boolean;
	reason: string;
};

export type PluginCapabilities = {
	resources: PluginResourceRequest[];
	network: PluginNetworkCapability;
	fs: PluginFsCapability;
};

/** Validated `manifest.json` contract for a Nextpress plugin. */
export type PluginManifest = {
	schemaVersion: 1;
	slug: string;
	name: string;
	version: string;
	description: string;
	author: {
		name: string;
		url?: string;
	};
	requiresNextpress: string;
	entry: "index.js" | "index.ts";
	runsWhen: PluginRunsWhen;
	hooks: {
		actions: PluginActionName[];
		filters: PluginFilterName[];
	};
	capabilities: PluginCapabilities;
	assets: string[];
	settings: PluginSettingsSchemaMap;
};

/** Capabilities explicitly approved by a main-site admin for an installed plugin. */
export type PluginGrantedCapabilities = {
	resources: PluginResourceScope[];
	network: {
		enabled: boolean;
		domains: string[];
	};
	fs: {
		enabled: boolean;
	};
};

/** Difference between currently granted permissions and a new version's manifest. */
export type PluginCapabilityDiff = {
	addedResources: PluginResourceScope[];
	removedResources: PluginResourceScope[];
	networkNewlyEnabled: boolean;
	addedNetworkDomains: string[];
	fsNewlyEnabled: boolean;
	requiresReapproval: boolean;
};

export type PluginScanSeverity = "block" | "warn";

export type PluginScanFinding = {
	code: string;
	severity: PluginScanSeverity;
	message: string;
	line?: number;
	column?: number;
};

export type PluginScanReport = {
	passed: boolean;
	scannedAt: string;
	blocks: PluginScanFinding[];
	warnings: PluginScanFinding[];
	detectedAssets: string[];
	detectedWriteScopes: PluginResourceScope[];
};

export type PluginSecurityScoreFactor = {
	code: string;
	delta: number;
	reason: string;
};

export type PluginSecurityScoreBreakdown = {
	score: number;
	factors: PluginSecurityScoreFactor[];
};

/** Tight runtime, storage, and package limits enforced across every plugin layer. */
export const PLUGIN_LIMITS = {
	FILTER_TIMEOUT_MS: 150,
	ACTION_TIMEOUT_MS: 2_000,
	LIFECYCLE_TIMEOUT_MS: 5_000,
	RPC_TIMEOUT_MS: 1_500,
	MAX_RPC_CALLS_PER_HOOK: 10,
	POOL_SIZE: 1,
	POOL_MAX_QUEUE: 32,
	POOL_RECYCLE_AFTER: 500,
	WASM_MEMORY_DEFAULT_MB: 32,
	WASM_MEMORY_MAX_MB: 64,
	VM_WORKER_MEMORY_MB: 64,
	MAX_FRAME_BYTES: 256 * 1024,
	HARD_MAX_FRAME_BYTES: 1024 * 1024,
	MAX_PACKAGE_BYTES: 2 * 1024 * 1024,
	MAX_MANIFEST_BYTES: 32 * 1024,
	MAX_ENTRY_BYTES: 256 * 1024,
	MAX_ASSET_FILES: 20,
	MAX_ASSETS_TOTAL_BYTES: 1_536 * 1024,
	MAX_STORAGE_KEYS: 100,
	MAX_STORAGE_BYTES: 1024 * 1024,
	MAX_STORAGE_KEY_LENGTH: 128,
	MAX_EVENT_PAYLOAD_BYTES: 32 * 1024,
	MAX_FETCH_PER_HOOK: 5,
	MAX_FETCH_PER_MINUTE: 60,
	MAX_FETCH_RESPONSE_BYTES: 512 * 1024,
	MAX_LOG_LINES_PER_HOOK: 20,
	MAX_LOG_LINE_BYTES: 1024,
	CIRCUIT_BREAKER_THRESHOLD: 5,
	CIRCUIT_BREAKER_WINDOW_MS: 60_000,
	WARMUP_MAX_CONCURRENCY: 2,
} as const;

/** Safe descriptor returned by `nextpress.use({ asset: "name" })`. */
export type PluginAsset = {
	name: string;
	mimeType: string;
	text?: string;
	base64: string;
	byteSize: number;
};

/** Safe response returned by host-proxied `nextpress.fetch(url, init)`. */
export type PluginFetchResponse = {
	status: number;
	ok: boolean;
	headers: Record<string, string>;
	text: string;
};

export type PluginFetchInit = {
	method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
	headers?: Record<string, string>;
	body?: string;
};

/** Host-bridged context passed into `createPlugin(nextpress)`. */
export type NextpressPluginContext = {
	resources: {
		posts: {
			list: (params?: { limit?: number; offset?: number; status?: string }) => Promise<Record<string, unknown>[]>;
			get: (params: { id: string }) => Promise<Record<string, unknown> | null>;
			update: (params: { id: string; data: Record<string, unknown> }) => Promise<Record<string, unknown>>;
		};
		pages: {
			list: (params?: { limit?: number; offset?: number; status?: string }) => Promise<Record<string, unknown>[]>;
			get: (params: { id: string }) => Promise<Record<string, unknown> | null>;
			update: (params: { id: string; data: Record<string, unknown> }) => Promise<Record<string, unknown>>;
		};
		blogs: {
			list: () => Promise<Record<string, unknown>[]>;
			get: (params: { id: string }) => Promise<Record<string, unknown> | null>;
		};
		comments: {
			list: (params?: { postId?: string; status?: string; limit?: number }) => Promise<Record<string, unknown>[]>;
		};
		media: {
			list: (params?: { limit?: number; offset?: number }) => Promise<Record<string, unknown>[]>;
			get: (params: { id: string }) => Promise<Record<string, unknown> | null>;
		};
		options: {
			get: (params: { name: string }) => Promise<string | null>;
			set: (params: { name: string; value: string }) => Promise<{ name: string; value: string }>;
		};
	};
	use: {
		(request: { asset: string }): Promise<PluginAsset>;
		(request: { settings: true }): Promise<Record<string, unknown>>;
	};
	storage: {
		get: (key: string) => Promise<unknown | null>;
		set: (key: string, value: unknown) => Promise<{ ok: true }>;
		delete: (key: string) => Promise<{ deleted: boolean }>;
		keys: () => Promise<string[]>;
	};
	events: {
		emit: (name: string, payload?: Record<string, unknown>) => Promise<{ ok: true }>;
	};
	fetch: (url: string, init?: PluginFetchInit) => Promise<PluginFetchResponse>;
	log: {
		info: (message: string, data?: Record<string, unknown>) => void;
		warn: (message: string, data?: Record<string, unknown>) => void;
		error: (message: string, data?: Record<string, unknown>) => void;
	};
};

/** Plain object returned by a plugin's default `createPlugin` factory. */
export type NextpressPluginDefinition = {
	onActivate?: () => Promise<void> | void;
	onDeactivate?: () => Promise<void> | void;
	actions?: Partial<Record<PluginActionName, (event: Record<string, unknown>) => Promise<void> | void>>;
	filters?: Partial<Record<PluginFilterName, (value: string, meta?: Record<string, unknown>) => Promise<string> | string>>;
};
