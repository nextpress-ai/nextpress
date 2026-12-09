import path from "node:path";
import {
	calculatePluginSecurityScore,
	grantedCapabilitiesFromManifest,
	parsePluginManifest,
	type PluginGrantedCapabilities,
	type PluginManifest,
	type PluginRuntimeTier,
	type PluginSiteStatus,
} from "@shared/plugins";
import { scanPluginSource } from "@shared/plugins/ast-scanner";
import type { models as ModelsType } from "../../../storage";
import { verifyPluginFilesOnDisk } from "../verify-files";
import type {
	PluginRepositoryAdapter,
	PluginResourceGateway,
	PluginStorageAdapter,
	RunnablePluginRecord,
} from "../index";

function toRunnableRecord(row: Awaited<ReturnType<typeof ModelsType.plugins.findById>>): RunnablePluginRecord | null {
	if (!row || !row.slug || !row.installPath || !row.contentHash) return null;
	const parsed = parsePluginManifest(row.manifest);
	if (!parsed.ok) return null;

	const rawGranted = row.grantedCapabilities as Partial<PluginGrantedCapabilities> | null;
	const grantedCapabilities: PluginGrantedCapabilities =
		rawGranted && Array.isArray(rawGranted.resources) && rawGranted.network && rawGranted.fs
			? (rawGranted as PluginGrantedCapabilities)
			: grantedCapabilitiesFromManifest(parsed.manifest);

	const tier: PluginRuntimeTier =
		row.runtimeTier === "vm" || row.runtimeTier === "worker" ? row.runtimeTier : "wasm";

	return {
		id: row.id,
		slug: row.slug,
		version: row.version,
		runtimeTier: tier,
		installPath: row.installPath,
		entryFilePath: path.join(row.installPath, parsed.manifest.entry),
		contentHash: row.contentHash,
		manifest: parsed.manifest,
		grantedCapabilities,
	};
}

/** Wires Nextpress Postgres models to the Plugin Runtime Manager repository contract. */
export function createNextpressPluginRepository(models: typeof ModelsType): PluginRepositoryAdapter {
	return {
		listRunnablePlugins: async () => {
			const all = await models.plugins.findMany();
			return all.map(toRunnableRecord).filter((item): item is RunnablePluginRecord => item !== null);
		},

		listActiveSiteBindings: async () => {
			const rows = await models.sitePlugins.findActive();
			return rows.map((row) => ({
				siteId: row.siteId,
				pluginId: row.pluginId,
				status: (row.status as PluginSiteStatus) ?? "inactive",
				settings: (row.settings && typeof row.settings === "object" ? row.settings : {}) as Record<string, unknown>,
				failureCount: row.failureCount ?? 0,
				lastError: row.lastError ?? null,
			}));
		},

		getPluginById: async (pluginId) => {
			const row = await models.plugins.findById(pluginId);
			return toRunnableRecord(row);
		},

		getSiteBinding: async ({ pluginId, siteId }) => {
			const row = await models.sitePlugins.findBySiteAndPlugin(siteId, pluginId);
			if (!row) return null;
			return {
				siteId: row.siteId,
				pluginId: row.pluginId,
				status: (row.status as PluginSiteStatus) ?? "inactive",
				settings: (row.settings && typeof row.settings === "object" ? row.settings : {}) as Record<string, unknown>,
				failureCount: row.failureCount ?? 0,
				lastError: row.lastError ?? null,
			};
		},

		updateSiteBindingStatus: async ({ pluginId, siteId, status, failureCount, lastError }) => {
			await models.sitePlugins.upsertForSite({
				siteId,
				pluginId,
				status,
				...(failureCount !== undefined ? { failureCount } : {}),
				...(lastError !== undefined ? { lastError } : {}),
				...(status === "active" ? { activatedAt: new Date() } : {}),
			});
		},

		updatePluginLastError: async ({ pluginId, lastError }) => {
			await models.plugins.update(pluginId, { lastError, updatedAt: new Date() } as any);
		},
	};
}

/** Wires plugin-private key-value storage (`nextpress.storage`) to the `plugin_storage` table. */
export function createNextpressPluginStorage(models: typeof ModelsType): PluginStorageAdapter {
	return {
		get: async ({ pluginId, siteId, key }) => {
			const row = await models.pluginStorage.findEntry(pluginId, siteId, key);
			return row ? row.value : null;
		},

		set: async ({ pluginId, siteId, key, value, byteSize }) => {
			await models.pluginStorage.setEntry({ pluginId, siteId, key, value, byteSize });
			return { ok: true };
		},

		delete: async ({ pluginId, siteId, key }) => {
			const deleted = await models.pluginStorage.deleteEntry(pluginId, siteId, key);
			return { deleted };
		},

		keys: async ({ pluginId, siteId }) => {
			const rows = await models.pluginStorage.findAllForPluginSite(pluginId, siteId);
			return rows.map((row) => row.key).sort();
		},

		usage: async ({ pluginId, siteId }) => {
			const rows = await models.pluginStorage.findAllForPluginSite(pluginId, siteId);
			let totalBytes = 0;
			for (const row of rows) {
				totalBytes += row.byteSize ?? 0;
			}
			return { keyCount: rows.length, totalBytes };
		},
	};
}

/** Wires `nextpress.resources.*` directly to Nextpress site-scoped models (zero HTTP round-trip). */
export function createNextpressResourceGateway(models: typeof ModelsType): PluginResourceGateway {
	const siteBlogIds = async (siteId: string): Promise<Set<string>> => {
		const siteBlogs = await models.blogs.findManyWhere([{ where: "siteId", equals: siteId }]);
		return new Set(siteBlogs.map((b) => b.id));
	};

	return {
		posts: {
			list: async ({ siteId, limit = 20, offset = 0, status }) => {
				const blogIds = await siteBlogIds(siteId);
				const all = await models.posts.findMany({ limit: 200 });
				return all
					.filter((post) => post.blogId && blogIds.has(post.blogId) && (!status || post.status === status))
					.slice(offset, offset + limit) as unknown as Record<string, unknown>[];
			},
			get: async ({ siteId, id }) => {
				const post = await models.posts.findById(id);
				if (!post || !post.blogId) return null;
				const blogIds = await siteBlogIds(siteId);
				if (!blogIds.has(post.blogId)) return null;
				return post as unknown as Record<string, unknown>;
			},
			update: async ({ siteId, id, data }) => {
				const post = await models.posts.findById(id);
				if (!post || !post.blogId) throw new Error("Post not found.");
				const blogIds = await siteBlogIds(siteId);
				if (!blogIds.has(post.blogId)) throw new Error("Post does not belong to this site.");
				const safePatch: Record<string, unknown> = {};
				for (const key of ["title", "excerpt", "status", "other"]) {
					if (key in data) safePatch[key] = data[key];
				}
				const updated = await models.posts.update(id, { ...safePatch, updatedAt: new Date() } as any);
				return updated as unknown as Record<string, unknown>;
			},
		},

		pages: {
			list: async ({ siteId, limit = 20, offset = 0, status }) => {
				const rows = await models.pages.findManyWhere(
					status
						? [
								{ where: "siteId", equals: siteId },
								{ where: "status", equals: status },
							]
						: [{ where: "siteId", equals: siteId }],
					{ limit, offset },
				);
				return rows as unknown as Record<string, unknown>[];
			},
			get: async ({ siteId, id }) => {
				const page = await models.pages.findById(id);
				if (!page || page.siteId !== siteId) return null;
				return page as unknown as Record<string, unknown>;
			},
			update: async ({ siteId, id, data }) => {
				const page = await models.pages.findById(id);
				if (!page || page.siteId !== siteId) throw new Error("Page not found.");
				const safePatch: Record<string, unknown> = {};
				for (const key of ["title", "excerpt", "status", "other"]) {
					if (key in data) safePatch[key] = data[key];
				}
				const updated = await models.pages.update(id, { ...safePatch, updatedAt: new Date() } as any);
				return updated as unknown as Record<string, unknown>;
			},
		},

		blogs: {
			list: async ({ siteId }) => {
				const rows = await models.blogs.findManyWhere([{ where: "siteId", equals: siteId }]);
				return rows as unknown as Record<string, unknown>[];
			},
			get: async ({ siteId, id }) => {
				const row = await models.blogs.findById(id);
				if (!row || row.siteId !== siteId) return null;
				return row as unknown as Record<string, unknown>;
			},
		},

		comments: {
			list: async ({ siteId, postId, status, limit = 20 }) => {
				const blogIds = await siteBlogIds(siteId);
				const sitePosts = (await models.posts.findMany({ limit: 500 })).filter((p) => p.blogId && blogIds.has(p.blogId));
				const sitePostIds = new Set(sitePosts.map((p) => p.id));
				const rows = await models.comments.findMany({ limit: 200 });
				return rows
					.filter(
						(comment) =>
							comment.postId &&
							sitePostIds.has(comment.postId) &&
							(!postId || comment.postId === postId) &&
							(!status || comment.status === status),
					)
					.slice(0, limit) as unknown as Record<string, unknown>[];
			},
		},

		media: {
			list: async ({ siteId, limit = 20, offset = 0 }) => {
				const rows = await models.media.findManyWhere([{ where: "siteId", equals: siteId }], { limit, offset });
				return rows as unknown as Record<string, unknown>[];
			},
			get: async ({ siteId, id }) => {
				const row = await models.media.findById(id);
				if (!row || row.siteId !== siteId) return null;
				return row as unknown as Record<string, unknown>;
			},
		},

		options: {
			get: async ({ siteId, name }) => {
				const row = await models.options.getOption(name, siteId);
				return row?.value ?? null;
			},
			set: async ({ siteId, name, value }) => {
				await models.options.setOption({ siteId, name, value });
				return { name, value };
			},
		},
	};
}

/**
 * Ensures the built-in `sample-reading-time` plugin is registered in the `plugins` table
 * as installed and inactive (off by default) so admins can inspect and toggle it immediately.
 */
export async function seedBuiltinSamplePlugin({
	models,
	pluginsRootDir,
	logger = console,
}: {
	models: typeof ModelsType;
	pluginsRootDir: string;
	logger?: Pick<Console, "info" | "warn" | "error">;
}): Promise<void> {
	const sampleDir = path.resolve(pluginsRootDir, "sample-reading-time");
	try {
		const existing = await models.plugins.findBySlug("sample-reading-time");
		if (existing) return;

		const users = await models.users.findMany({ limit: 1 });
		const authorId = users[0]?.id;
		if (!authorId) return;

		const verified = await verifyPluginFilesOnDisk({
			pluginDir: sampleDir,
			writeCompiledIfMissing: true,
		});
		if (!verified.ok) {
			logger.warn("[plugins.seed] Built-in sample plugin skipped", {
				atFunction: "seedBuiltinSamplePlugin",
				sampleDir,
				reason: verified.error,
			});
			return;
		}

		const scanReport = scanPluginSource({
			source: verified.entrySource,
			fileName: verified.manifest.entry,
			manifest: verified.manifest,
		});
		const score = calculatePluginSecurityScore({
			source: "builtin",
			manifest: verified.manifest,
			scanReport,
		});

		await models.plugins.create({
			slug: verified.manifest.slug,
			name: verified.manifest.name,
			description: verified.manifest.description,
			version: verified.manifest.version,
			requires: verified.manifest.requiresNextpress,
			runsWhen: verified.manifest.runsWhen,
			authorId,
			status: "inactive",
			source: "builtin",
			contentHash: verified.contentHash,
			manifest: verified.manifest as unknown as PluginManifest,
			scanReport,
			securityScore: score.score,
			runtimeTier: "wasm",
			grantedCapabilities: grantedCapabilitiesFromManifest(verified.manifest),
			installPath: sampleDir,
		} as any);
	} catch (error) {
		// Safe when schema has not been migrated yet (for example older DB before db:push).
		logger.warn("[plugins.seed] Could not seed built-in sample plugin", {
			atFunction: "seedBuiltinSamplePlugin",
			error,
		});
	}
}
