import { z } from "zod";
import { PLUGIN_RUNS_WHEN } from "../plugin-record";
import {
	PLUGIN_ALLOWED_ACTIONS,
	PLUGIN_ALLOWED_FILTERS,
	PLUGIN_ALLOWED_RESOURCE_SCOPES,
	PLUGIN_LIMITS,
	type PluginGrantedCapabilities,
	type PluginManifest,
} from "./types";

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const ASSET_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/;
const SETTING_KEY_REGEX = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export const pluginSlugSchema = z
	.string()
	.trim()
	.min(2, "Plugin slug must be at least 2 characters.")
	.max(64, "Plugin slug must be 64 characters or fewer.")
	.regex(SLUG_REGEX, "Plugin slug must use lowercase letters, numbers, and hyphens only.");

const assetPathSchema = z
	.string()
	.trim()
	.min(1)
	.max(120)
	.regex(ASSET_NAME_REGEX, "Asset path contains disallowed characters.")
	.refine((value) => !value.includes("..") && !value.startsWith("/") && !value.includes("\\"), {
		message: "Asset path must stay inside the assets folder.",
	});

const httpUrlSchema = z
	.string()
	.trim()
	.url()
	.refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
		message: "URL must start with http:// or https://.",
	});

const domainSchema = z
	.string()
	.trim()
	.toLowerCase()
	.regex(DOMAIN_REGEX, "Network domain must be a valid public hostname (no scheme or path).");

const settingFieldSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("string"),
		label: z.string().trim().min(1).max(80),
		description: z.string().trim().max(240).optional(),
		default: z.string().max(2000).optional(),
		required: z.boolean().optional(),
		min: z.number().int().min(0).optional(),
		max: z.number().int().min(1).max(10_000).optional(),
		pattern: z.string().max(200).optional(),
	}),
	z.object({
		type: z.literal("number"),
		label: z.string().trim().min(1).max(80),
		description: z.string().trim().max(240).optional(),
		default: z.number().finite().optional(),
		required: z.boolean().optional(),
		min: z.number().finite().optional(),
		max: z.number().finite().optional(),
		integer: z.boolean().optional(),
	}),
	z.object({
		type: z.literal("boolean"),
		label: z.string().trim().min(1).max(80),
		description: z.string().trim().max(240).optional(),
		default: z.boolean().optional(),
		required: z.boolean().optional(),
	}),
	z.object({
		type: z.literal("enum"),
		label: z.string().trim().min(1).max(80),
		description: z.string().trim().max(240).optional(),
		options: z.tuple([z.string().min(1).max(80)]).rest(z.string().min(1).max(80)),
		default: z.string().min(1).max(80).optional(),
		required: z.boolean().optional(),
	}),
	z.object({
		type: z.literal("url"),
		label: z.string().trim().min(1).max(80),
		description: z.string().trim().max(240).optional(),
		default: httpUrlSchema.optional(),
		required: z.boolean().optional(),
	}),
	z.object({
		type: z.literal("secret"),
		label: z.string().trim().min(1).max(80),
		description: z.string().trim().max(240).optional(),
		required: z.boolean().optional(),
		min: z.number().int().min(0).optional(),
		max: z.number().int().min(1).max(4096).optional(),
	}),
]);

const settingsMapSchema = z
	.record(z.string().regex(SETTING_KEY_REGEX, "Setting key must start with a letter and use letters, numbers, or underscores."), settingFieldSchema)
	.default({})
	.refine((map) => Object.keys(map).length <= 40, {
		message: "A plugin may declare at most 40 settings fields.",
	});

const resourceCapabilitySchema = z.object({
	scope: z.enum(PLUGIN_ALLOWED_RESOURCE_SCOPES),
	reason: z.string().trim().min(8, "Explain why the plugin needs this resource permission.").max(240),
});

const networkCapabilitySchema = z
	.object({
		enabled: z.boolean().default(false),
		domains: z.array(domainSchema).max(20).default([]),
		reason: z.string().trim().max(240).default(""),
	})
	.superRefine((network, ctx) => {
		if (network.enabled && network.domains.length === 0) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["domains"],
				message: "Network access requires at least one allowlisted domain.",
			});
		}
		if (network.enabled && network.reason.trim().length < 8) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["reason"],
				message: "Explain why the plugin needs network access.",
			});
		}
	});

const fsCapabilitySchema = z
	.object({
		enabled: z.boolean().default(false),
		reason: z.string().trim().max(240).default(""),
	})
	.superRefine((fsCap, ctx) => {
		if (fsCap.enabled && fsCap.reason.trim().length < 8) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["reason"],
				message: "Explain why the plugin needs filesystem access.",
			});
		}
	});

/** Strict Zod schema for validating a plugin's `manifest.json`. */
export const pluginManifestSchema = z
	.object({
		schemaVersion: z.literal(1),
		slug: pluginSlugSchema,
		name: z.string().trim().min(2).max(80),
		version: z.string().trim().regex(SEMVER_REGEX, "Version must follow semver (for example 1.0.0)."),
		description: z.string().trim().min(10).max(500),
		author: z.object({
			name: z.string().trim().min(1).max(80),
			url: httpUrlSchema.optional(),
		}),
		requiresNextpress: z.string().trim().min(1).max(32).default(">=1.0.0"),
		entry: z.enum(["index.js", "index.ts"]),
		runsWhen: z.enum(PLUGIN_RUNS_WHEN).default("always"),
		hooks: z
			.object({
				actions: z.array(z.enum(PLUGIN_ALLOWED_ACTIONS)).max(20).default([]),
				filters: z.array(z.enum(PLUGIN_ALLOWED_FILTERS)).max(10).default([]),
			})
			.default({ actions: [], filters: [] }),
		capabilities: z
			.object({
				resources: z.array(resourceCapabilitySchema).max(20).default([]),
				network: networkCapabilitySchema.default({ enabled: false, domains: [], reason: "" }),
				fs: fsCapabilitySchema.default({ enabled: false, reason: "" }),
			})
			.default({
				resources: [],
				network: { enabled: false, domains: [], reason: "" },
				fs: { enabled: false, reason: "" },
			}),
		assets: z.array(assetPathSchema).max(PLUGIN_LIMITS.MAX_ASSET_FILES).default([]),
		settings: settingsMapSchema,
	})
	.superRefine((manifest, ctx) => {
		const seenScopes = new Set<string>();
		for (const item of manifest.capabilities.resources) {
			if (seenScopes.has(item.scope)) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["capabilities", "resources"],
					message: `Duplicate resource capability: ${item.scope}.`,
				});
			}
			seenScopes.add(item.scope);
		}

		for (const [key, field] of Object.entries(manifest.settings)) {
			if (field.type === "enum" && field.default !== undefined && !field.options.includes(field.default)) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["settings", key, "default"],
					message: `Default value for "${key}" must be one of its declared options.`,
				});
			}
		}
	});

export type ManifestParseResult =
	| { ok: true; manifest: PluginManifest }
	| { ok: false; errors: string[] };

/** Validates raw parsed JSON against the plugin manifest schema. */
export function parsePluginManifest(input: unknown): ManifestParseResult {
	const parsed = pluginManifestSchema.safeParse(input);
	if (!parsed.success) {
		const errors = parsed.error.issues.map((issue) => {
			const fieldPath = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
			return `${fieldPath}${issue.message}`;
		});
		return { ok: false, errors };
	}

	const manifest: PluginManifest = {
		...parsed.data,
		hooks: {
			actions: [...new Set(parsed.data.hooks.actions)],
			filters: [...new Set(parsed.data.hooks.filters)],
		},
		capabilities: {
			...parsed.data.capabilities,
			network: {
				...parsed.data.capabilities.network,
				domains: [...new Set(parsed.data.capabilities.network.domains)],
			},
		},
		assets: [...new Set(parsed.data.assets)],
	};
	return { ok: true, manifest };
}

/** Converts a manifest's requested capabilities into an approved grant shape. */
export function grantedCapabilitiesFromManifest(manifest: PluginManifest): PluginGrantedCapabilities {
	return {
		resources: manifest.capabilities.resources.map((item) => item.scope),
		network: {
			enabled: manifest.capabilities.network.enabled,
			domains: [...manifest.capabilities.network.domains],
		},
		fs: {
			enabled: manifest.capabilities.fs.enabled,
		},
	};
}
