---
title: How plugins work
description: How NextPress isolates plugins, checks permissions, warms sandboxes at startup, and keeps your site responsive.
order: 1
type: Concept
---

# How plugins work

Plugins extend NextPress with server-side actions and content filters. Every third-party plugin runs inside a locked-down WebAssembly sandbox powered by `@nilejs/future`, separated from the main server process, database credentials, and host filesystem.

## Isolation and startup warmup

Active plugins warm up automatically right after NextPress finishes booting. Each active plugin stays warm as a persistent sandbox sidecar so live requests do not wait for cold starts.

- Third-party plugins from the Marketplace or direct GitHub URLs run in a WebAssembly isolate with network, filesystem, and host environment variables turned off by default.
- No API keys or database secrets ever enter a plugin sandbox.
- A plugin interacts with your site only through the `nextpress` context object passed into its factory function.

## Permissions and per-site control

Plugins are installed once globally by a main-site administrator, then turned on and configured per site.

- Every installed plugin starts **off** on every site.
- A plugin enabled on Site A can only read or update content belonging to Site A.
- Before installation or any update that adds permissions, NextPress shows every requested resource scope (`posts:read`, `posts:write`, `pages:read`, and so on), any requested outbound network domains, and the author's stated reason for each.

## Limits and freeze protection

A broken or slow plugin cannot freeze your site or exhaust server memory.

| Limit | Default | What happens when exceeded |
| --- | --- | --- |
| Filter hook time limit | 150 milliseconds | The sandbox stops, restarts cleanly, and the page renders with the unfiltered content |
| Action hook time limit | 2 seconds | The sandbox stops and logs the timeout; the HTTP request already finished |
| Host calls per hook | 10 calls | Extra calls return a limit error to the plugin |
| Pending work queue | 32 items | Extra work drops cleanly without stalling the server |
| Package size | 2 MB total (256 KB entry, maximum 20 assets) | Rejected before installation |
| Plugin private storage | 100 keys, 1 MB per site | Extra writes return a limit error |
| Outbound HTTP (when approved) | 5 requests per hook, 60 per minute, 512 KB body | Rate limited and blocked from private or internal addresses |
| Repeated failures | 5 crashes or timeouts within 1 minute | The plugin pauses automatically for that site and shows an alert in the admin |

## Marketplace copy and direct GitHub installs

- **NextPress Cloud Marketplace:** When an author submits or upgrades a plugin, NextPress Cloud downloads the repository at an exact commit, runs file and static security checks, and stores its own verified archive. Your server installs from that stored copy, so installs keep working even if the author's GitHub repository goes offline later.
- **Direct GitHub URL:** You can also install a personal, unlisted, or private plugin from its GitHub repository URL. Private repositories accept a single-use GitHub token during download that is never saved.

## Security scores (1 to 10)

Every plugin starts at a score of **1**.

- **1:** New unverified submissions and all direct GitHub repository installs.
- **2 to 6:** Automated Marketplace checks based on a clean static security scan, verified repository submission, read-only permissions, and no outbound network or filesystem access. Requesting network access, filesystem access, or having scan warnings caps the automated score at **3**.
- **7 to 10:** Reserved for verified publishers with clean release history, manual security reviews, or official built-in plugins.

## See also

- [Authoring a plugin](authoring.md)
- [Publishing to the Marketplace](publishing.md)
