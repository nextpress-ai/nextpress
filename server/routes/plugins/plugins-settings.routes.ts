import { Router, type RequestHandler } from "express";
import type { Deps } from "../shared/deps";
import { asyncHandler } from "../shared/async-handler";
import { publishedPageCache } from "../../lib/published-page-cache";
import {
	mergePluginSettingsPreservingSecrets,
	parsePluginManifest,
	redactPluginSettings,
	validatePluginSettings,
} from "@shared/plugins";
import type { PluginManager } from "../../lib/plugins";
import { settingsUpdateSchema } from "./plugins-helpers";

/** Per-site plugin settings routes validated against the compiled manifest Zod schema. */
export function createPluginsSettingsRoutes({
	deps,
	mainSiteAdmin,
	pluginManager,
}: {
	deps: Deps;
	mainSiteAdmin: RequestHandler;
	pluginManager?: PluginManager;
}) {
	const router = Router();
	const { models, requireAuth } = deps;

	router.get(
		"/plugins/:id/settings",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const siteId = typeof req.query.siteId === "string" ? req.query.siteId.trim() : "";
			if (!siteId) {
				return res.status(400).json({ message: "Pick a site first to view plugin settings." });
			}
			const plugin: any = await models.plugins.findById(req.params.id);
			if (!plugin) return res.status(404).json({ message: "Plugin not found." });

			const parsedManifest = parsePluginManifest(plugin.manifest);
			const schemaMap = parsedManifest.ok ? parsedManifest.manifest.settings : {};
			const binding = models.sitePlugins?.findBySiteAndPlugin
				? await models.sitePlugins.findBySiteAndPlugin(siteId, plugin.id)
				: null;
			const rawValues = (binding?.settings ?? {}) as Record<string, unknown>;

			res.json({
				schema: schemaMap,
				settings: redactPluginSettings({ schemaMap, values: rawValues }),
			});
		}),
	);

	router.put(
		"/plugins/:id/settings",
		requireAuth,
		mainSiteAdmin,
		asyncHandler(async (req, res) => {
			const parsedBody = settingsUpdateSchema.safeParse(req.body);
			if (!parsedBody.success) {
				return res.status(400).json({ message: "Provide a site and valid settings values." });
			}

			const plugin: any = await models.plugins.findById(req.params.id);
			if (!plugin) return res.status(404).json({ message: "Plugin not found." });

			const parsedManifest = parsePluginManifest(plugin.manifest);
			if (!parsedManifest.ok) {
				return res.status(400).json({ message: "This plugin has no declarative settings manifest." });
			}

			const schemaMap = parsedManifest.manifest.settings;
			const existingBinding = models.sitePlugins?.findBySiteAndPlugin
				? await models.sitePlugins.findBySiteAndPlugin(parsedBody.data.siteId, plugin.id)
				: null;
			const existingValues = (existingBinding?.settings ?? {}) as Record<string, unknown>;

			const merged = mergePluginSettingsPreservingSecrets({
				schemaMap,
				existing: existingValues,
				incoming: parsedBody.data.settings,
			});

			const validated = validatePluginSettings({ schemaMap, values: merged });
			if (!validated.ok) {
				return res.status(400).json({
					message: validated.errors[0] ?? "Settings values did not pass validation.",
					errors: validated.errors,
				});
			}

			await models.sitePlugins.upsertForSite({
				siteId: parsedBody.data.siteId,
				pluginId: plugin.id,
				settings: validated.values,
			});

			pluginManager?.updateSiteSettingsCache({
				pluginId: plugin.id,
				siteId: parsedBody.data.siteId,
				settings: validated.values,
			});
			publishedPageCache.clear();

			res.json({
				settings: redactPluginSettings({ schemaMap, values: validated.values }),
			});
		}),
	);

	return router;
}
