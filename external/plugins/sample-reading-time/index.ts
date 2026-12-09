import type { NextpressPluginContext, NextpressPluginDefinition } from "../../../shared/plugins/types";

/**
 * Built-in reference plugin demonstrating declarative settings, asset reads,
 * scoped resource access, plugin-private storage, events, actions, and filters.
 */
export default function createPlugin(nextpress: NextpressPluginContext): NextpressPluginDefinition {
	if (!nextpress) {
		throw new Error("Nextpress context not found");
	}

	const countWords = (text: string): number =>
		text
			.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
			.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
			.replace(/<[^>]+>/g, " ")
			.trim()
			.split(/\s+/)
			.filter(Boolean).length;

	return {
		async onActivate() {
			nextpress.log.info("Reading Time plugin activated");
		},

		async onDeactivate() {
			nextpress.log.info("Reading Time plugin deactivated");
		},

		actions: {
			"post.published": async (event) => {
				const postId = typeof event.postId === "string" ? event.postId : typeof event.id === "string" ? event.id : "";
				if (!postId) return;

				const settings = await nextpress.use({ settings: true });
				const wpm = typeof settings.wordsPerMinute === "number" ? settings.wordsPerMinute : 200;
				const post = await nextpress.resources.posts.get({ id: postId });
				const excerpt = post && typeof post.excerpt === "string" ? post.excerpt : "";
				const minutes = Math.max(1, Math.ceil(countWords(excerpt) / wpm));

				await nextpress.storage.set(`post:${postId}`, {
					minutes,
					updatedAt: Date.now(),
				});
				await nextpress.events.emit("calculated", { postId, minutes });
			},
		},

		filters: {
			"content.render": async (html, meta) => {
				if (!meta || meta.isPost !== true) {
					return html;
				}
				const settings = await nextpress.use({ settings: true });
				const wpm = typeof settings.wordsPerMinute === "number" ? settings.wordsPerMinute : 200;
				const prefix = typeof settings.badgePrefix === "string" ? settings.badgePrefix : "Estimated read:";
				const asset = await nextpress.use({ asset: "badge.txt" });
				const minutes = Math.max(1, Math.ceil(countWords(html) / wpm));
				const badgeHtml = (asset.text ?? "")
					.replace("{{prefix}}", prefix)
					.replace("{{minutes}}", String(minutes));

				if (html.includes("</main>")) {
					return html.replace("<main", `${badgeHtml}<main`);
				}
				return `${badgeHtml}\n${html}`;
			},
		},
	};
}
