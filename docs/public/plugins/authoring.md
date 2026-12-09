---
title: Authoring a plugin
description: Package layout, manifest.json fields, the createPlugin factory contract, and how to read settings, assets, and site resources.
order: 2
type: Guide
---

# Authoring a plugin

A NextPress plugin is a small folder with a static manifest, a single entry file, and an optional `assets` folder. You write one default factory function that receives the `nextpress` context and returns your action and filter handlers.

## Required files

Put these files at the root of your plugin repository:

| Path | Required | Rules |
| --- | --- | --- |
| `manifest.json` | Yes | Valid JSON, maximum 32 KB |
| `index.ts` or `index.js` | Yes (one only) | Single self-contained file, maximum 256 KB, zero runtime imports |
| `assets/*` | Optional | Up to 20 files, maximum 1.5 MB combined; every file used must be listed in `manifest.json` |
| `README.md` and `LICENSE` | Optional | Plain text or Markdown |

Symlinks, hidden files, and nested source folders outside `assets/` are rejected during scanning and loading.

## Writing `manifest.json`

Declare your metadata, hooks, permissions (with plain reasons for site owners), assets, and optional settings fields in `manifest.json`:

```json
{
  "schemaVersion": 1,
  "slug": "sample-reading-time",
  "name": "Reading Time",
  "version": "1.0.0",
  "description": "Adds an estimated reading time notice to published posts.",
  "author": {
    "name": "Your Name",
    "url": "https://github.com/your-handle"
  },
  "requiresNextpress": ">=1.0.0",
  "entry": "index.ts",
  "runsWhen": "rendering",
  "hooks": {
    "actions": ["post.published"],
    "filters": ["content.render"]
  },
  "capabilities": {
    "resources": [
      {
        "scope": "posts:read",
        "reason": "Reads post text to estimate reading time."
      }
    ],
    "network": {
      "enabled": false,
      "domains": [],
      "reason": ""
    },
    "fs": {
      "enabled": false,
      "reason": ""
    }
  },
  "assets": ["badge.txt"],
  "settings": {
    "wordsPerMinute": {
      "type": "number",
      "label": "Reading speed (words per minute)",
      "description": "Average reading speed used for estimates.",
      "default": 200,
      "min": 50,
      "max": 1000,
      "integer": true,
      "required": true
    },
    "badgePrefix": {
      "type": "string",
      "label": "Label prefix",
      "default": "Estimated read:",
      "max": 60
    }
  }
}
```

NextPress compiles the `settings` map into a strict Zod schema on the server and builds the admin settings form automatically. Supported field types are `string`, `number`, `boolean`, `enum`, `url`, and `secret` (masked in the admin UI and scrubbed from logs).

## Writing `index.ts` or `index.js`

Export a single default factory function that checks for `nextpress` and returns `{ onActivate?, onDeactivate?, actions, filters }`. Type-only imports (`import type ...`) are allowed when using `index.ts`; runtime imports and `require()` calls are blocked.

```ts
export default function createPlugin(nextpress) {
  if (!nextpress) {
    throw new Error("Nextpress context not found");
  }

  return {
    async onActivate() {
      nextpress.log.info("Reading Time activated");
    },

    async onDeactivate() {
      nextpress.log.info("Reading Time deactivated");
    },

    actions: {
      "post.published": async (event) => {
        const settings = await nextpress.use({ settings: true });
        const post = await nextpress.resources.posts.get({ id: String(event.postId) });

        if (!post) {
          return;
        }

        const words = String(post.excerpt || "").trim().split(/\s+/).filter(Boolean).length;
        const minutes = Math.max(1, Math.ceil(words / Number(settings.wordsPerMinute || 200)));

        await nextpress.storage.set(`post:${post.id}`, { minutes, updatedAt: Date.now() });
        await nextpress.events.emit("calculated", { postId: post.id, minutes });
      },
    },

    filters: {
      "content.render": async (html, meta) => {
        if (!meta || meta.isPost !== true) {
          return html;
        }

        const settings = await nextpress.use({ settings: true });
        const template = await nextpress.use({ asset: "badge.txt" });
        const words = html.replace(/<[^>]+>/g, " ").trim().split(/\s+/).filter(Boolean).length;
        const minutes = Math.max(1, Math.ceil(words / Number(settings.wordsPerMinute || 200)));
        const badge = String(template.text || "")
          .replace("{{prefix}}", String(settings.badgePrefix || "Estimated read:"))
          .replace("{{minutes}}", String(minutes));

        return `${badge}\n${html}`;
      },
    },
  };
}
```

## Available `nextpress` context methods

- `nextpress.resources`: Read or update site content (`posts`, `pages`, `blogs`, `comments`, `media`, `options`). Calls require the matching scope in `manifest.json` and stay scoped to the active site.
- `nextpress.use({ asset: "name" })`: Reads a file declared in `manifest.assets` from your `assets/` folder.
- `nextpress.use({ settings: true })`: Returns the current site's validated settings with manifest defaults applied.
- `nextpress.storage`: Plugin-private JSON key-value store (`get`, `set`, `delete`, `keys`) scoped to your plugin and the active site.
- `nextpress.events.emit(name, payload)`: Emits a namespaced `plugin.<slug>.<name>` event (maximum 32 KB JSON payload).
- `nextpress.fetch(url, init)`: Sends an outbound HTTP request through the host proxy when `capabilities.network.enabled` is true and the hostname is listed in `capabilities.network.domains`.
- `nextpress.log`: Writes structured logs (`info`, `warn`, `error`) tagged with your plugin ID and site ID.

## Supported hooks

- **Actions:** `post.saved`, `post.published`, `post.deleted`, `page.saved`, `page.published`, `page.deleted`, `comment.created`, `comment.approved`, `media.uploaded`, `form.submitted`.
- **Filters:** `content.render`, `post.before_save`, `page.head_html`.

## Testing locally

1. Push your plugin to a GitHub repository (public or private) or inspect the built-in `external/plugins/sample-reading-time/` example.
2. In your NextPress admin, open **Plugins** and select **Install from GitHub**.
3. Enter your repository URL (and a single-use token if the repository is private), review the scan summary and permissions, and approve installation.
4. Enable the plugin for a site and configure its settings from the list.

## See also

- [How plugins work](overview.md)
- [Publishing to the Marketplace](publishing.md)
