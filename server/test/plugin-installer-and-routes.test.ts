import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scanPluginSource } from "@shared/plugins/ast-scanner";
import { calculatePluginSecurityScore } from "@shared/plugins";
import {
	createPluginInstaller,
	extractAllowlistedTarGz,
	packPluginTarGz,
	parseGithubRepoUrl,
	verifyPluginFilesOnDisk,
} from "../lib/plugins";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeSampleFiles(overrides?: { version?: string; extraScope?: { scope: string; reason: string } }) {
	const manifest = {
		schemaVersion: 1,
		slug: "demo-callout",
		name: "Demo Callout",
		version: overrides?.version ?? "1.0.0",
		description: "Adds a clean notice banner to rendered posts.",
		author: { name: "Jane Doe", url: "https://github.com/janedoe" },
		requiresNextpress: ">=1.0.0",
		entry: "index.js",
		runsWhen: "rendering",
		hooks: { actions: ["post.published"], filters: ["content.render"] },
		capabilities: {
			resources: [
				{ scope: "posts:read", reason: "Reads post title to personalize banner." },
				...(overrides?.extraScope ? [overrides.extraScope] : []),
			],
			network: { enabled: false, domains: [], reason: "" },
			fs: { enabled: false, reason: "" },
		},
		assets: ["banner.txt"],
		settings: {
			label: { type: "string", label: "Banner label", default: "Note:" },
		},
	};

	const entry = `
export default function createPlugin(nextpress) {
  if (!nextpress) throw new Error("Nextpress context not found");
  return {
    filters: {
      "content.render": async (html) => {
        const asset = await nextpress.use({ asset: "banner.txt" });
        return (asset.text || "") + html;
      },
    },
  };
}
`;
	return [
		{ relativePath: "manifest.json", content: Buffer.from(JSON.stringify(manifest, null, 2), "utf8") },
		{ relativePath: "index.js", content: Buffer.from(entry, "utf8") },
		{ relativePath: "assets/banner.txt", content: Buffer.from("<p>Banner</p>", "utf8") },
	];
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
});

describe("Plugin archive, installer, capability-diff update, and built-in sample", () => {
	it("verifies built-in external/plugins/sample-reading-time cleanly with score 10", async () => {
		const sampleDir = path.resolve(process.cwd(), "external/plugins/sample-reading-time");
		const verified = await verifyPluginFilesOnDisk({ pluginDir: sampleDir });
		expect(verified.ok).toBe(true);
		if (!verified.ok) return;

		const scan = scanPluginSource({
			source: verified.entrySource,
			fileName: verified.manifest.entry,
			manifest: verified.manifest,
		});
		expect(scan.passed).toBe(true);
		expect(scan.blocks).toHaveLength(0);
		expect(scan.warnings).toHaveLength(0);

		const score = calculatePluginSecurityScore({
			source: "builtin",
			manifest: verified.manifest,
			scanReport: scan,
		});
		expect(score.score).toBe(10);
	});

	it("packs and extracts allowlisted .tar.gz archives while ignoring disallowed paths", async () => {
		const files = [
			...makeSampleFiles(),
			{ relativePath: ".env", content: Buffer.from("SECRET=123", "utf8") },
			{ relativePath: "src/helper.js", content: Buffer.from("export const x = 1;", "utf8") },
		];
		const archive = await packPluginTarGz(files);
		const extracted = await extractAllowlistedTarGz({ archiveBytes: archive });
		expect(extracted.ok).toBe(true);
		if (extracted.ok) {
			const paths = extracted.files.map((f) => f.relativePath).sort();
			expect(paths).toEqual(["assets/banner.txt", "index.js", "manifest.json"]);
		}
	});

	it("installs from Nextpress Cloud stored copy, requires approval on expanded update, rolls back, and trashes on uninstall", async () => {
		const pluginsRoot = await makeTempDir("np-plugins-root-");
		const trashRoot = await makeTempDir("np-plugins-trash-");

		const v1Archive = await packPluginTarGz(makeSampleFiles({ version: "1.0.0" }));
		const v2Archive = await packPluginTarGz(
			makeSampleFiles({
				version: "1.1.0",
				extraScope: { scope: "posts:write", reason: "Updates post metadata automatically." },
			}),
		);

		const mockFetch = vi.fn(async (rawUrl: string | URL) => {
			const url = String(rawUrl);
			if (url.endsWith("/api/marketplace/plugins/demo-callout")) {
				return new Response(
					JSON.stringify({
						plugin: {
							slug: "demo-callout",
							latestVersion: "1.0.0",
							repoUrl: "https://github.com/janedoe/demo-callout",
							securityScore: 6,
						},
						versions: [
							{ version: "1.0.0", commitSha: "a".repeat(40), securityScore: 6 },
							{ version: "1.1.0", commitSha: "b".repeat(40), securityScore: 5 },
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.endsWith("/versions/1.0.0/download")) {
				return new Response(v1Archive, { status: 200 });
			}
			if (url.endsWith("/versions/1.1.0/download")) {
				return new Response(v2Archive, { status: 200 });
			}
			if (url.endsWith("/install-ping")) {
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response("Not found", { status: 404 });
		});

		const installer = createPluginInstaller({
			pluginsRootDir: pluginsRoot,
			trashRootDir: trashRoot,
			getCloudUrl: () => "https://cloud.nextpress.test",
			fetchImpl: mockFetch as unknown as typeof globalThis.fetch,
		});

		// 1. Stage & commit v1 from Marketplace stored copy (no GitHub calls made!)
		const preview1 = await installer.stageFromMarketplace({ slug: "demo-callout", version: "1.0.0" });
		expect(preview1.ok).toBe(true);
		if (!preview1.ok) return;
		expect(preview1.preview.securityScore.score).toBe(6);

		const installed = await installer.commitStagedInstall({ stagingId: preview1.preview.stagingId });
		expect(installed.ok).toBe(true);
		if (!installed.ok) return;

		const v1Manifest = JSON.parse(await fs.readFile(path.join(installed.installPath, "manifest.json"), "utf8"));
		expect(v1Manifest.version).toBe("1.0.0");

		// 2. Stage v2 with newly added posts:write -> must pause with needs_approval
		const preview2 = await installer.stageFromMarketplace({ slug: "demo-callout", version: "1.1.0" });
		expect(preview2.ok).toBe(true);
		if (!preview2.ok) return;

		const paused = await installer.commitStagedUpdate({
			stagingId: preview2.preview.stagingId,
			existingSlug: "demo-callout",
			existingInstallPath: installed.installPath,
			grantedCapabilities: installed.grantedCapabilities,
			approveExpandedCapabilities: false,
		});
		expect(paused.ok).toBe(true);
		if (!paused.ok) return;
		expect(paused.status).toBe("needs_approval");
		if (paused.status === "needs_approval") {
			expect(paused.diff.addedResources).toEqual(["posts:write"]);
		}

		// 3. Approve expanded permissions -> swaps to v1.1.0, then verify rollback restores v1.0.0
		const swapped = await installer.commitStagedUpdate({
			stagingId: preview2.preview.stagingId,
			existingSlug: "demo-callout",
			existingInstallPath: installed.installPath,
			grantedCapabilities: installed.grantedCapabilities,
			approveExpandedCapabilities: true,
		});
		expect(swapped.ok).toBe(true);
		if (!swapped.ok || swapped.status !== "updated") return;

		const v2Manifest = JSON.parse(await fs.readFile(path.join(installed.installPath, "manifest.json"), "utf8"));
		expect(v2Manifest.version).toBe("1.1.0");

		await installer.rollbackUpdate({ installPath: swapped.installPath, backupPath: swapped.backupPath });
		const restoredManifest = JSON.parse(await fs.readFile(path.join(installed.installPath, "manifest.json"), "utf8"));
		expect(restoredManifest.version).toBe("1.0.0");

		// 4. Uninstall moves directory to /trash/plugins instead of rm
		await installer.moveInstalledPluginToTrash({ slug: "demo-callout", installPath: installed.installPath });
		const trashedEntries = await fs.readdir(trashRoot);
		expect(trashedEntries.some((name) => name.startsWith("demo-callout-"))).toBe(true);
	});

	it("stages a private direct GitHub repository using a single-use token and assigns score 1", async () => {
		expect(parseGithubRepoUrl("https://github.com/alice/my-plugin.git")?.normalizedUrl).toBe(
			"https://github.com/alice/my-plugin",
		);
		expect(parseGithubRepoUrl("https://evil.com/alice/my-plugin")).toBeNull();

		const pluginsRoot = await makeTempDir("np-direct-root-");
		const prefixedFiles = makeSampleFiles().map((f) => ({
			relativePath: `alice-my-plugin-1234567/${f.relativePath}`,
			content: f.content,
		}));
		const ghTarball = await packPluginTarGz(prefixedFiles);
		let capturedAuthHeader: string | null = null;

		const mockFetch = vi.fn(async (rawUrl: string | URL, init?: RequestInit) => {
			const headers = (init?.headers ?? {}) as Record<string, string>;
			capturedAuthHeader = headers.Authorization ?? null;
			const url = String(rawUrl);
			if (url.includes("/commits/")) {
				return new Response(JSON.stringify({ sha: "c".repeat(40) }), { status: 200 });
			}
			if (url.includes("/tarball/")) {
				return new Response(ghTarball, { status: 200 });
			}
			return new Response("Not found", { status: 404 });
		});

		const installer = createPluginInstaller({
			pluginsRootDir: pluginsRoot,
			getCloudUrl: () => null,
			fetchImpl: mockFetch as unknown as typeof globalThis.fetch,
		});

		const preview = await installer.stageFromGithubUrl({
			repoUrl: "https://github.com/alice/my-plugin",
			ref: "v1.0.0",
			githubToken: "ghp_single_use_secret_token",
		});
		expect(preview.ok).toBe(true);
		if (!preview.ok) return;
		expect(capturedAuthHeader).toBe("Bearer ghp_single_use_secret_token");
		expect(preview.preview.source).toBe("github_direct");
		expect(preview.preview.securityScore.score).toBe(1);
		expect(preview.preview.commitSha).toBe("c".repeat(40));
	});
});
