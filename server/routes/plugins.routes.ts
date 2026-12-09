import { Router } from "express";
import type { Deps } from "./shared/deps";
import { asyncHandler } from "./shared/async-handler";
import { requireMainSiteAdmin } from "../lib/access";
import { publishedPageCache } from "../lib/published-page-cache";
import { createPluginInputSchema, pluginNameTaken } from "@shared/plugin-record";
import { parsePluginManifest, redactPluginSettings } from "@shared/plugins";
import {
	createPluginInstaller,
	type PluginInstaller,
	type PluginManager,
} from "../lib/plugins";
import { getAuthSecret, getNextpressCloudUrl, getPluginsDir } from "../config";
import {
	DEFAULT_PLUGIN_REQUIRES,
	DEFAULT_PLUGIN_VERSION,
	isPluginNameConflict,
	toRunnablePlugin,
} from "./plugins/plugins-helpers";
import { createPluginsInstallRoutes } from "./plugins/plugins-install.routes";
import { createPluginsSettingsRoutes } from "./plugins/plugins-settings.routes";

export type CreatePluginsRoutesOptions = {
	pluginManager?: PluginManager;
	pluginInstaller?: PluginInstaller;
	getCloudUrl?: () => string | null;
	fetchImpl?: typeof globalThis.fetch;
};

/**
 * Composes plugin inventory, Marketplace/GitHub install, update, per-site activation,
 * declarative settings, and safe uninstall routes under `/api/plugins*`.
 */
export function createPluginsRoutes(deps: Deps, options: CreatePluginsRoutesOptions = {}) {
	const router = Router();
	const { models, requireAuth, authService, hooks } = deps;
	const mainSiteAdmin = requireMainSiteAdmin({ models });
	const getCloudUrl = options.getCloudUrl ?? getNextpressCloudUrl;
	const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
	const pluginManager = options.pluginManager;
	const installer =
		options.pluginInstaller ??
		createPluginInstaller({
			pluginsRootDir: getPluginsDir(),
			getCloudUrl,
			instanceSalt: getAuthSecret(),
			fetchImpl,
		});

	// Mount install/marketplace/update and per-site settings sub-routers first so static paths match before `:id`.
	router.use(
		createPluginsInstallRoutes({
			deps,
			mainSiteAdmin,
			installer,
			pluginManager,
			getCloudUrl,
			fetchImpl,
		}),
	);
	router.use(createPluginsSettingsRoutes({ deps, mainSiteAdmin, pluginManager }));

	router.get(
		"/plugins",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const siteId = typeof req.query.siteId === "string" && req.query.siteId.trim() ? req.query.siteId.trim() : null;
			const plugins = await models.plugins.findMany();
			const healthById = new Map((pluginManager?.getHealth() ?? []).map((h) => [h.pluginId, h]));

			let siteBindingsByPlugin = new Map<string, any>();
			if (siteId && models.sitePlugins?.findBySite) {
				try {
					const bindings = await models.sitePlugins.findBySite(siteId);
					siteBindingsByPlugin = new Map(bindings.map((b) => [b.pluginId, b]));
				} catch {
					// Pre-migration fallback when site_plugins does not exist yet.
				}
			}

			const enriched = plugins.map((plugin: any) => {
				const binding = siteBindingsByPlugin.get(plugin.id);
				const parsedManifest = parsePluginManifest(plugin.manifest);
				const settingsSchema = parsedManifest.ok ? parsedManifest.manifest.settings : {};
				const rawSettings =
					binding?.settings && typeof binding.settings === "object"
						? (binding.settings as Record<string, unknown>)
						: {};
				const health = healthById.get(plugin.id);

				return {
					...plugin,
					runnable: Boolean(plugin.installPath && plugin.contentHash && parsedManifest.ok),
					siteStatus: binding?.status ?? "inactive",
					siteFailureCount: binding?.failureCount ?? 0,
					siteLastError: binding?.lastError ?? null,
					siteSettings: redactPluginSettings({ schemaMap: settingsSchema, values: rawSettings }),
					runtimeReady: health?.ready ?? false,
				};
			});

			res.json(enriched);
		}),
	);

	router.post(
		"/plugins",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const userId = authService.getCurrentUserId(req);
			if (!userId) return res.status(401).json({ message: "You must be signed in to add plugins." });

			const parsed = createPluginInputSchema.safeParse(req.body);
			if (!parsed.success) return res.status(400).json({ message: "Enter a name for the plugin." });

			const existing = await models.plugins.findMany();
			if (pluginNameTaken({ name: parsed.data.name, existing: existing.map((row) => row.name) })) {
				return res.status(409).json({
					message: "A plugin with that name already exists. Choose a different name.",
					code: "PLUGIN_NAME_EXISTS",
				});
			}

			try {
				const plugin = await models.plugins.create({
					name: parsed.data.name,
					description: parsed.data.description || null,
					version: parsed.data.version ?? DEFAULT_PLUGIN_VERSION,
					runsWhen: parsed.data.runsWhen ?? "rendering",
					authorId: userId,
					status: "inactive",
					requires: DEFAULT_PLUGIN_REQUIRES,
				});
				res.status(201).json(plugin);
			} catch (error) {
				console.error("Error creating plugin:", { atFunction: "plugins.create", userId, error });
				if (isPluginNameConflict(error)) {
					return res.status(409).json({
						message: "A plugin with that name already exists. Choose a different name.",
						code: "PLUGIN_NAME_EXISTS",
					});
				}
				throw error;
			}
		}),
	);

	router.post(
		"/plugins/:id/activate",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const plugin: any = await models.plugins.findById(req.params.id);
			if (!plugin) return res.status(404).json({ message: "That plugin is gone. Refresh the list and try again." });

			const siteId =
				typeof req.body?.siteId === "string" && req.body.siteId.trim()
					? req.body.siteId.trim()
					: typeof req.query.siteId === "string" && req.query.siteId.trim()
						? req.query.siteId.trim()
						: null;

			const runnable = toRunnablePlugin(plugin);
			if (siteId && runnable && pluginManager) {
				const existingBinding = models.sitePlugins?.findBySiteAndPlugin
					? await models.sitePlugins.findBySiteAndPlugin(siteId, plugin.id)
					: null;
				const currentSettings = (existingBinding?.settings ?? {}) as Record<string, unknown>;

				const activated = await pluginManager.activateForSite({ plugin: runnable, siteId, settings: currentSettings });
				if (!activated.ok) return res.status(400).json({ message: activated.error });

				if (models.sitePlugins?.upsertForSite) {
					await models.sitePlugins.upsertForSite({
						siteId,
						pluginId: plugin.id,
						status: "active",
						failureCount: 0,
						lastError: null,
						activatedAt: new Date(),
					});
				}
				const updated = plugin.status === "active" ? plugin : await models.plugins.activate(plugin.id);
				publishedPageCache.clear();
				hooks.doAction("activate_plugin", updated);
				return res.json({ ...updated, siteStatus: "active" });
			}

			const updated = plugin.status === "active" ? plugin : await models.plugins.activate(plugin.id);
			hooks.doAction("activate_plugin", updated);
			res.json(updated);
		}),
	);

	router.post(
		"/plugins/:id/deactivate",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const plugin: any = await models.plugins.findById(req.params.id);
			if (!plugin) return res.status(404).json({ message: "That plugin is gone. Refresh the list and try again." });

			const siteId =
				typeof req.body?.siteId === "string" && req.body.siteId.trim()
					? req.body.siteId.trim()
					: typeof req.query.siteId === "string" && req.query.siteId.trim()
						? req.query.siteId.trim()
						: null;

			if (siteId && pluginManager) {
				await pluginManager.deactivateForSite({ pluginId: plugin.id, siteId });
				if (models.sitePlugins?.upsertForSite) {
					await models.sitePlugins.upsertForSite({ siteId, pluginId: plugin.id, status: "inactive", lastError: null });
				}
				const remaining = models.sitePlugins?.findByPlugin
					? (await models.sitePlugins.findByPlugin(plugin.id)).filter((b) => b.status === "active")
					: [];
				const updated = remaining.length === 0 ? await models.plugins.deactivate(plugin.id) : plugin;
				publishedPageCache.clear();
				hooks.doAction("deactivate_plugin", updated);
				return res.json({ ...updated, siteStatus: "inactive" });
			}

			if (pluginManager) await pluginManager.unloadPlugin(plugin.id);
			const updated = plugin.status === "inactive" ? plugin : await models.plugins.deactivate(plugin.id);
			publishedPageCache.clear();
			hooks.doAction("deactivate_plugin", updated);
			res.json(updated);
		}),
	);

	router.delete(
		"/plugins/:id",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const plugin: any = await models.plugins.findById(req.params.id);
			if (!plugin) return res.status(404).json({ message: "That plugin is gone. Refresh the list and try again." });

			if (pluginManager) await pluginManager.unloadPlugin(plugin.id);
			if (plugin.status === "active") {
				await models.plugins.deactivate(plugin.id);
				hooks.doAction("deactivate_plugin", { ...plugin, status: "inactive" });
			}
			if (plugin.installPath && plugin.slug && plugin.source !== "builtin") {
				await installer.moveInstalledPluginToTrash({ slug: plugin.slug, installPath: plugin.installPath });
			}
			if (models.pluginStorage?.deleteAllForPlugin) {
				await models.pluginStorage.deleteAllForPlugin(plugin.id).catch(() => undefined);
			}
			await models.plugins.delete(plugin.id);
			publishedPageCache.clear();
			res.status(204).send();
		}),
	);

	return router;
}
