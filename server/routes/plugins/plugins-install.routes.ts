import { Router, type RequestHandler } from "express";
import type { Deps } from "../shared/deps";
import { asyncHandler } from "../shared/async-handler";
import { publishedPageCache } from "../../lib/published-page-cache";
import type { PluginGrantedCapabilities, PluginManifest } from "@shared/plugins";
import type { PluginInstaller, PluginManager } from "../../lib/plugins";
import {
	commitInstallSchema,
	commitUpdateSchema,
	previewInstallSchema,
	toRunnablePlugin,
} from "./plugins-helpers";

/**
 * Marketplace proxy, staged preview/install, and staged update (with capability diff & rollback) routes.
 */
export function createPluginsInstallRoutes({
	deps,
	mainSiteAdmin,
	installer,
	pluginManager,
	getCloudUrl,
	fetchImpl,
}: {
	deps: Deps;
	mainSiteAdmin: RequestHandler;
	installer: PluginInstaller;
	pluginManager?: PluginManager;
	getCloudUrl: () => string | null;
	fetchImpl: typeof globalThis.fetch;
}) {
	const router = Router();
	const { models, requireAuth, authService } = deps;

	router.get(
		"/plugins/marketplace",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const cloudUrl = getCloudUrl();
			if (!cloudUrl) {
				return res.json({
					configured: false,
					plugins: [],
					total: 0,
					message: "Connect NEXTPRESS_CLOUD_URL to browse the Marketplace, or install directly from a GitHub repository URL.",
				});
			}

			const params = new URLSearchParams();
			if (typeof req.query.q === "string" && req.query.q.trim()) params.set("q", req.query.q.trim());
			if (typeof req.query.sort === "string" && req.query.sort.trim()) params.set("sort", req.query.sort.trim());
			if (typeof req.query.page === "string") params.set("page", req.query.page);

			try {
				const response = await fetchImpl(`${cloudUrl}/api/marketplace/plugins?${params.toString()}`);
				if (!response.ok) {
					return res.status(502).json({
						configured: true,
						plugins: [],
						message: "Could not reach Nextpress Cloud Marketplace right now.",
					});
				}
				res.json({ configured: true, ...((await response.json()) as Record<string, unknown>) });
			} catch (error) {
				console.error("[plugins.marketplace] Catalog fetch failed", {
					atFunction: "plugins.marketplace.list",
					cloudUrl,
					error,
				});
				res.status(502).json({
					configured: true,
					plugins: [],
					message: "Could not reach Nextpress Cloud Marketplace right now.",
				});
			}
		}),
	);

	router.get(
		"/plugins/marketplace/:slug",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const cloudUrl = getCloudUrl();
			if (!cloudUrl) {
				return res.status(503).json({ message: "Nextpress Cloud Marketplace is not configured on this server." });
			}
			try {
				const response = await fetchImpl(`${cloudUrl}/api/marketplace/plugins/${encodeURIComponent(req.params.slug)}`);
				if (response.status === 404) {
					return res.status(404).json({ message: "Plugin not found in the Marketplace." });
				}
				if (!response.ok) {
					return res.status(502).json({ message: "Could not load plugin details from Nextpress Cloud." });
				}
				res.json(await response.json());
			} catch (error) {
				console.error("[plugins.marketplace] Detail fetch failed", {
					atFunction: "plugins.marketplace.detail",
					slug: req.params.slug,
					error,
				});
				res.status(502).json({ message: "Could not reach Nextpress Cloud Marketplace right now." });
			}
		}),
	);

	router.post(
		"/plugins/preview-install",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const parsed = previewInstallSchema.safeParse(req.body);
			if (!parsed.success) {
				return res.status(400).json({ message: "Enter a valid Marketplace slug or GitHub repository URL." });
			}

			const staged =
				parsed.data.source === "marketplace"
					? await installer.stageFromMarketplace({ slug: parsed.data.slug, version: parsed.data.version })
					: await installer.stageFromGithubUrl({
							repoUrl: parsed.data.repoUrl,
							ref: parsed.data.ref,
							githubToken: parsed.data.githubToken,
						});

			if (!staged.ok) return res.status(400).json({ message: staged.error });
			res.json(staged.preview);
		}),
	);

	router.post(
		"/plugins/install",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const userId = authService.getCurrentUserId(req);
			if (!userId) return res.status(401).json({ message: "You must be signed in to install plugins." });

			const parsed = commitInstallSchema.safeParse(req.body);
			if (!parsed.success) return res.status(400).json({ message: "Missing install preview identifier." });

			const committed = await installer.commitStagedInstall({ stagingId: parsed.data.stagingId });
			if (!committed.ok) return res.status(400).json({ message: committed.error });

			const { staged, installPath, grantedCapabilities } = committed;
			const existingBySlug = models.plugins.findBySlug ? await models.plugins.findBySlug(staged.manifest.slug) : null;
			if (existingBySlug) {
				await installer.moveInstalledPluginToTrash({ slug: staged.manifest.slug, installPath });
				return res.status(409).json({
					message: `A plugin with slug "${staged.manifest.slug}" is already installed.`,
					code: "PLUGIN_NAME_EXISTS",
				});
			}

			const plugin = await models.plugins.create({
				slug: staged.manifest.slug,
				name: staged.manifest.name,
				description: staged.manifest.description,
				version: staged.manifest.version,
				requires: staged.manifest.requiresNextpress,
				runsWhen: staged.manifest.runsWhen,
				authorId: userId,
				status: "inactive",
				source: staged.source,
				marketplaceSlug: staged.marketplaceSlug,
				repoUrl: staged.repoUrl,
				commitSha: staged.commitSha,
				contentHash: staged.contentHash,
				manifest: staged.manifest as unknown as PluginManifest,
				scanReport: staged.scanReport,
				securityScore: staged.securityScore.score,
				runtimeTier: "wasm",
				grantedCapabilities,
				installPath,
			} as any);

			if (staged.source === "marketplace" && staged.marketplaceSlug) {
				void installer.pingMarketplaceInstall({ slug: staged.marketplaceSlug, version: staged.manifest.version });
			}
			res.status(201).json(plugin);
		}),
	);

	router.post(
		"/plugins/:id/preview-update",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const plugin: any = await models.plugins.findById(req.params.id);
			if (!plugin) return res.status(404).json({ message: "That plugin is gone. Refresh the list and try again." });

			const version = typeof req.body?.version === "string" ? req.body.version.trim() : undefined;
			const ref = typeof req.body?.ref === "string" ? req.body.ref.trim() : undefined;
			const githubToken = typeof req.body?.githubToken === "string" ? req.body.githubToken.trim() : undefined;

			let staged;
			if (plugin.source === "marketplace" && plugin.marketplaceSlug) {
				staged = await installer.stageFromMarketplace({ slug: plugin.marketplaceSlug, version });
			} else if (plugin.repoUrl) {
				staged = await installer.stageFromGithubUrl({ repoUrl: plugin.repoUrl, ref, githubToken });
			} else {
				return res.status(400).json({ message: "Built-in or inventory-only plugins cannot be updated remotely." });
			}

			if (!staged.ok) return res.status(400).json({ message: staged.error });
			res.json(staged.preview);
		}),
	);

	router.post(
		"/plugins/:id/update",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const plugin: any = await models.plugins.findById(req.params.id);
			if (!plugin || !plugin.slug || !plugin.installPath) {
				return res.status(404).json({ message: "Runnable plugin not found." });
			}

			const parsed = commitUpdateSchema.safeParse(req.body);
			if (!parsed.success) return res.status(400).json({ message: "Missing update staging identifier." });

			const granted = (plugin.grantedCapabilities ?? {
				resources: [],
				network: { enabled: false, domains: [] },
				fs: { enabled: false },
			}) as PluginGrantedCapabilities;

			const swapped = await installer.commitStagedUpdate({
				stagingId: parsed.data.stagingId,
				existingSlug: plugin.slug,
				existingInstallPath: plugin.installPath,
				grantedCapabilities: granted,
				approveExpandedCapabilities: parsed.data.approveExpandedCapabilities,
			});

			if (!swapped.ok) return res.status(400).json({ message: swapped.error });
			if (swapped.status === "needs_approval") {
				return res.status(200).json({ status: "needs_approval", diff: swapped.diff, preview: swapped.staged });
			}

			const activeBindings = models.sitePlugins?.findByPlugin
				? (await models.sitePlugins.findByPlugin(plugin.id)).filter((b) => b.status === "active")
				: [];

			if (pluginManager) await pluginManager.unloadPlugin(plugin.id);

			const updatedCandidate = {
				...plugin,
				name: swapped.staged.manifest.name,
				description: swapped.staged.manifest.description,
				version: swapped.staged.manifest.version,
				runsWhen: swapped.staged.manifest.runsWhen,
				commitSha: swapped.staged.commitSha,
				contentHash: swapped.staged.contentHash,
				manifest: swapped.staged.manifest,
				scanReport: swapped.staged.scanReport,
				securityScore: swapped.staged.securityScore.score,
				grantedCapabilities: swapped.grantedCapabilities,
			};

			if (pluginManager && activeBindings.length > 0) {
				const runnable = toRunnablePlugin(updatedCandidate);
				if (runnable) {
					const first = activeBindings[0];
					const check = await pluginManager.activateForSite({
						plugin: runnable,
						siteId: first.siteId,
						settings: (first.settings ?? {}) as Record<string, unknown>,
					});
					if (!check.ok) {
						await installer.rollbackUpdate({ installPath: swapped.installPath, backupPath: swapped.backupPath });
						const prevRunnable = toRunnablePlugin(plugin);
						if (prevRunnable) {
							for (const b of activeBindings) {
								await pluginManager.activateForSite({
									plugin: prevRunnable,
									siteId: b.siteId,
									settings: (b.settings ?? {}) as Record<string, unknown>,
								});
							}
						}
						return res.status(500).json({ message: `Updated plugin failed to start and was rolled back: ${check.error}` });
					}
					for (const b of activeBindings.slice(1)) {
						await pluginManager.activateForSite({
							plugin: runnable,
							siteId: b.siteId,
							settings: (b.settings ?? {}) as Record<string, unknown>,
						});
					}
				}
			}

			const saved = await models.plugins.update(plugin.id, {
				name: swapped.staged.manifest.name,
				description: swapped.staged.manifest.description,
				version: swapped.staged.manifest.version,
				requires: swapped.staged.manifest.requiresNextpress,
				runsWhen: swapped.staged.manifest.runsWhen,
				commitSha: swapped.staged.commitSha,
				contentHash: swapped.staged.contentHash,
				manifest: swapped.staged.manifest,
				scanReport: swapped.staged.scanReport,
				securityScore: swapped.staged.securityScore.score,
				grantedCapabilities: swapped.grantedCapabilities,
				lastError: null,
				updatedAt: new Date(),
			} as any);

			await installer.removeBackupDir(swapped.backupPath);
			publishedPageCache.clear();
			res.json({ status: "updated", plugin: saved, diff: swapped.diff });
		}),
	);

	return router;
}
