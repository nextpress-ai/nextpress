---
title: Publishing to the Marketplace
description: How to submit your public GitHub plugin to NextPress Cloud Marketplace, publish upgrades, and raise your security score.
order: 3
type: Guide
---

# Publishing to the Marketplace

Publishing your plugin on NextPress Cloud Marketplace makes it discoverable directly inside every connected NextPress admin dashboard, along with ratings, install counts, and a security score.

## Before you submit

Confirm your public GitHub repository meets every requirement:

1. `manifest.json` sits at the repository root and passes schema validation with a unique lowercase `slug` and a semver `version`.
2. Exactly one entry file (`index.ts` or `index.js`) sits at the root with zero runtime `import` or `require` calls.
3. Every file referenced via `nextpress.use({ asset })` exists inside `assets/` and is listed under `manifest.assets`.
4. Every requested resource scope, network domain, and filesystem option includes a plain reason explaining why site owners should grant it.
5. Tag a clean release (for example `v1.0.0`) so the published version pins to a specific commit.

## Submitting your plugin

1. Sign in to NextPress Cloud and open **My Plugins** (`/dashboard/plugins`).
2. Enter your public GitHub repository URL, optional release tag or commit SHA, and short release notes.
3. Select **Submit to Marketplace**.

NextPress Cloud fetches the repository archive at that exact commit, verifies all expected files, runs the static security scanner, computes the SHA-256 content hash and security score, and stores an immutable `.tar.gz` copy. Self-hosted NextPress sites download directly from that stored copy rather than pulling from GitHub on install.

## Verifying repository ownership

You do not need to install a GitHub App or connect a GitHub OAuth account to prove you control the repository.

1. After submitting your plugin, open **My Plugins** (`/dashboard/plugins`) in NextPress Cloud.
2. Select **Download nextpress.config.json** (or copy the shown JSON snippet containing your `pluginId`, `slug`, and `verificationToken`).
3. Commit `nextpress.config.json` to the root of your repository and push it to your default branch.
4. Return to **My Plugins** and select **Verify ownership**.

NextPress Cloud reads `nextpress.config.json` from the repository root, confirms the `pluginId` and `verificationToken` match, marks the plugin as **Verified owner**, and adds `+1` to its security score. Future upgrades keep that verified status automatically.

## Publishing an upgrade

NextPress Cloud does not auto-pull changes from your branch. When you are ready to release a new version:

1. Bump `version` in `manifest.json` and push or tag your GitHub repository.
2. Open **My Plugins** in NextPress Cloud, enter the new tag or commit SHA next to your plugin, and select **Publish upgrade**.
3. NextPress Cloud re-runs all file, manifest, and static security checks, calculates any newly added permissions, and stores the new archive.

If your upgrade requests new resource scopes, new network domains, or filesystem access, existing site owners see a permission diff prompt and must approve the added permissions before the update takes effect.

## Raising your security score

New plugins start at a score of **1** and can earn up to **6** automatically:

- Pass the static security scan with zero warnings (+2).
- Submit from a verified public GitHub repository (+1).
- Request read-only or zero content permissions (+1).
- Avoid outbound network and filesystem permissions (+1).

Scores from **7 to 10** are assigned to verified publishers with clean release histories, plugins passing manual security review, or official built-in plugins.

## See also

- [How plugins work](overview.md)
- [Authoring a plugin](authoring.md)
