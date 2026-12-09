import { z } from "zod";
import {
	parsePluginManifest,
	type PluginGrantedCapabilities,
	type PluginRuntimeTier,
} from "@shared/plugins";
import type { RunnablePluginRecord } from "../../lib/plugins";

export const DEFAULT_PLUGIN_VERSION = "1.0.0";
export const DEFAULT_PLUGIN_REQUIRES = "1.0.0";

export const previewInstallSchema = z.discriminatedUnion("source", [
	z.object({
		source: z.literal("marketplace"),
		slug: z.string().trim().min(2).max(64),
		version: z.string().trim().min(1).max(32).optional(),
	}),
	z.object({
		source: z.literal("github_direct"),
		repoUrl: z.string().trim().url(),
		ref: z.string().trim().max(120).optional(),
		githubToken: z.string().trim().max(256).optional(),
	}),
]);

export const commitInstallSchema = z.object({
	stagingId: z.string().trim().min(1),
});

export const commitUpdateSchema = z.object({
	stagingId: z.string().trim().min(1),
	approveExpandedCapabilities: z.boolean().optional(),
});

export const settingsUpdateSchema = z.object({
	siteId: z.string().uuid(),
	settings: z.record(z.unknown()),
});

export function isPluginNameConflict(error: unknown): boolean {
	const raw = error instanceof Error ? error.message : String(error);
	return /plugins_name_unique|plugins_slug_unique|duplicate key.*plugins/i.test(raw);
}

/** Converts a persisted plugin DB row into a runnable record when files, hash, and manifest are present. */
export function toRunnablePlugin(row: any): RunnablePluginRecord | null {
	if (!row?.slug || !row?.installPath || !row?.contentHash) return null;
	const parsed = parsePluginManifest(row.manifest);
	if (!parsed.ok) return null;
	const tier: PluginRuntimeTier =
		row.runtimeTier === "vm" || row.runtimeTier === "worker" ? row.runtimeTier : "wasm";
	return {
		id: row.id,
		slug: row.slug,
		version: row.version,
		runtimeTier: tier,
		installPath: row.installPath,
		entryFilePath: `${row.installPath}/${parsed.manifest.entry}`,
		contentHash: row.contentHash,
		manifest: parsed.manifest,
		grantedCapabilities: row.grantedCapabilities as PluginGrantedCapabilities,
	};
}
