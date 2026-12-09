import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	calculatePluginSecurityScore,
	diffPluginCapabilities,
	grantedCapabilitiesFromManifest,
	type PluginCapabilityDiff,
	type PluginGrantedCapabilities,
	type PluginManifest,
	type PluginScanReport,
	type PluginSecurityScoreBreakdown,
	type PluginSource,
} from "@shared/plugins";
import { scanPluginSource } from "@shared/plugins/ast-scanner";
import { verifyPluginFilesOnDisk } from "../verify-files";
import { extractAllowlistedTarGz, writeExtractedFilesToDir } from "./package-archive";

const STAGING_TTL_MS = 10 * 60 * 1000;
const GITHUB_URL_REGEX = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

export type ParsedGithubRepo = {
	owner: string;
	repo: string;
	normalizedUrl: string;
};

/** Validates and normalizes a GitHub repository URL (`https://github.com/owner/repo`). */
export function parseGithubRepoUrl(rawUrl: string): ParsedGithubRepo | null {
	const match = GITHUB_URL_REGEX.exec(rawUrl.trim());
	if (!match) return null;
	const [, owner, repo] = match;
	if (!owner || !repo) return null;
	return {
		owner,
		repo,
		normalizedUrl: `https://github.com/${owner}/${repo}`,
	};
}

export type StagedPluginPreview = {
	stagingId: string;
	source: PluginSource;
	marketplaceSlug: string | null;
	repoUrl: string | null;
	commitSha: string | null;
	contentHash: string;
	manifest: PluginManifest;
	scanReport: PluginScanReport;
	securityScore: PluginSecurityScoreBreakdown;
	stagingDir: string;
	createdAt: number;
};

export type MarketplaceVersionDownload = {
	archiveBytes: Buffer;
	expectedHash?: string;
	commitSha?: string;
	repoUrl?: string;
	cloudSecurityScore?: number;
};

export type PluginInstaller = {
	stageFromMarketplace: (params: {
		slug: string;
		version?: string;
	}) => Promise<{ ok: true; preview: Omit<StagedPluginPreview, "stagingDir"> } | { ok: false; error: string }>;
	stageFromGithubUrl: (params: {
		repoUrl: string;
		ref?: string;
		githubToken?: string;
	}) => Promise<{ ok: true; preview: Omit<StagedPluginPreview, "stagingDir"> } | { ok: false; error: string }>;
	commitStagedInstall: (params: {
		stagingId: string;
	}) => Promise<
		| {
				ok: true;
				installPath: string;
				staged: Omit<StagedPluginPreview, "stagingDir">;
				grantedCapabilities: PluginGrantedCapabilities;
		  }
		| { ok: false; error: string }
	>;
	commitStagedUpdate: (params: {
		stagingId: string;
		existingSlug: string;
		existingInstallPath: string;
		grantedCapabilities: PluginGrantedCapabilities;
		approveExpandedCapabilities?: boolean;
	}) => Promise<
		| {
				ok: true;
				status: "updated";
				installPath: string;
				backupPath: string;
				staged: Omit<StagedPluginPreview, "stagingDir">;
				grantedCapabilities: PluginGrantedCapabilities;
				diff: PluginCapabilityDiff;
		  }
		| {
				ok: true;
				status: "needs_approval";
				diff: PluginCapabilityDiff;
				staged: Omit<StagedPluginPreview, "stagingDir">;
		  }
		| { ok: false; error: string }
	>;
	rollbackUpdate: (params: { installPath: string; backupPath: string }) => Promise<void>;
	removeBackupDir: (backupPath: string) => Promise<void>;
	moveInstalledPluginToTrash: (params: { slug: string; installPath: string }) => Promise<void>;
	pingMarketplaceInstall: (params: { slug: string; version: string }) => Promise<void>;
	cleanupExpiredStagings: () => Promise<void>;
};

/**
 * Handles downloading, verifying, scanning, staging, atomic installing, updating (with permission diffs),
 * rollback, and safe uninstalling of Nextpress plugins.
 *
 * Marketplace installs download directly from Nextpress Cloud's stored archive copy (independent of GitHub).
 * Direct GitHub URL installs accept optional single-use Personal Access Tokens that are never persisted.
 */
export function createPluginInstaller({
	pluginsRootDir,
	trashRootDir = path.resolve(process.cwd(), "trash", "plugins"),
	getCloudUrl,
	instanceSalt = "nextpress-instance",
	fetchImpl = globalThis.fetch.bind(globalThis),
	logger = console,
}: {
	pluginsRootDir: string;
	trashRootDir?: string;
	getCloudUrl: () => string | null;
	instanceSalt?: string;
	fetchImpl?: typeof globalThis.fetch;
	logger?: Pick<Console, "info" | "warn" | "error">;
}): PluginInstaller {
	const stagedMap = new Map<string, StagedPluginPreview>();

	const cleanupDir = async (dirPath: string): Promise<void> => {
		await fs.rm(dirPath, { recursive: true, force: true }).catch(() => undefined);
	};

	const cleanupExpiredStagings = async (): Promise<void> => {
		const cutoff = Date.now() - STAGING_TTL_MS;
		for (const [id, item] of stagedMap.entries()) {
			if (item.createdAt < cutoff) {
				stagedMap.delete(id);
				await cleanupDir(item.stagingDir);
			}
		}
	};

	const stageArchive = async ({
		archiveBytes,
		stripLeadingFolder,
		source,
		marketplaceSlug,
		repoUrl,
		commitSha,
		expectedHash,
		cloudSecurityScore,
	}: {
		archiveBytes: Buffer;
		stripLeadingFolder: boolean;
		source: PluginSource;
		marketplaceSlug: string | null;
		repoUrl: string | null;
		commitSha: string | null;
		expectedHash?: string;
		cloudSecurityScore?: number;
	}): Promise<{ ok: true; preview: Omit<StagedPluginPreview, "stagingDir"> } | { ok: false; error: string }> => {
		await cleanupExpiredStagings();

		const extracted = await extractAllowlistedTarGz({ archiveBytes, stripLeadingFolder });
		if (!extracted.ok) {
			return extracted;
		}

		const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), "np-plugin-stage-"));
		try {
			await writeExtractedFilesToDir({ targetDir: stagingDir, files: extracted.files });

			const verified = await verifyPluginFilesOnDisk({
				pluginDir: stagingDir,
				expectedHash,
				writeCompiledIfMissing: true,
			});
			if (!verified.ok) {
				await cleanupDir(stagingDir);
				return { ok: false, error: verified.error };
			}

			const scanReport = scanPluginSource({
				source: verified.entrySource,
				fileName: verified.manifest.entry,
				manifest: verified.manifest,
			});
			if (!scanReport.passed) {
				await cleanupDir(stagingDir);
				const summary = scanReport.blocks.map((item) => item.message).join(" ");
				return { ok: false, error: `Security scan blocked this plugin: ${summary}` };
			}

			const localScore = calculatePluginSecurityScore({
				source,
				manifest: verified.manifest,
				scanReport,
				verifiedGithubOwner: false,
			});

			const securityScore: PluginSecurityScoreBreakdown =
				source === "marketplace" && typeof cloudSecurityScore === "number" && cloudSecurityScore >= 1 && cloudSecurityScore <= 10
					? {
							score: cloudSecurityScore,
							factors: [
								...localScore.factors,
								{
									code: "CLOUD_SCORE",
									delta: 0,
									reason: `Nextpress Cloud Marketplace verified score: ${cloudSecurityScore}/10.`,
								},
							],
						}
					: localScore;

			const stagingId = `stg_${crypto.randomUUID()}`;
			const entry: StagedPluginPreview = {
				stagingId,
				source,
				marketplaceSlug,
				repoUrl,
				commitSha,
				contentHash: verified.contentHash,
				manifest: verified.manifest,
				scanReport,
				securityScore,
				stagingDir,
				createdAt: Date.now(),
			};
			stagedMap.set(stagingId, entry);

			const { stagingDir: _hidden, ...publicPreview } = entry;
			return { ok: true, preview: publicPreview };
		} catch (error) {
			await cleanupDir(stagingDir);
			logger.error("[plugins.installer] Failed staging plugin package", {
				atFunction: "stageArchive",
				source,
				marketplaceSlug,
				repoUrl,
				error,
			});
			return { ok: false, error: "Could not unpack and verify the plugin package." };
		}
	};

	const fetchFromMarketplace = async ({
		slug,
		version,
	}: {
		slug: string;
		version?: string;
	}): Promise<{ ok: true; data: MarketplaceVersionDownload } | { ok: false; error: string }> => {
		const cloudUrl = getCloudUrl();
		if (!cloudUrl) {
			return {
				ok: false,
				error: "Nextpress Cloud Marketplace is not configured on this server. Install using a direct GitHub repository URL instead.",
			};
		}

		try {
			const detailRes = await fetchImpl(`${cloudUrl}/api/marketplace/plugins/${encodeURIComponent(slug)}`);
			if (!detailRes.ok) {
				return { ok: false, error: "Could not find that plugin on Nextpress Cloud Marketplace." };
			}
			const detail = (await detailRes.json()) as {
				plugin?: {
					latestVersion?: string;
					repoUrl?: string;
					securityScore?: number;
				};
				versions?: Array<{
					version: string;
					commitSha?: string;
					contentHash?: string;
					securityScore?: number;
				}>;
			};

			const targetVersion = version ?? detail.plugin?.latestVersion;
			if (!targetVersion) {
				return { ok: false, error: "This Marketplace plugin does not have a published version yet." };
			}

			const versionMeta = detail.versions?.find((v) => v.version === targetVersion);
			const downloadRes = await fetchImpl(
				`${cloudUrl}/api/marketplace/plugins/${encodeURIComponent(slug)}/versions/${encodeURIComponent(targetVersion)}/download`,
			);
			if (!downloadRes.ok) {
				return { ok: false, error: "Could not download the stored plugin package from Nextpress Cloud." };
			}

			const arrayBuf = await downloadRes.arrayBuffer();
			const expectedHash = downloadRes.headers.get("x-content-sha256") ?? versionMeta?.contentHash;

			return {
				ok: true,
				data: {
					archiveBytes: Buffer.from(arrayBuf),
					expectedHash: expectedHash ?? undefined,
					commitSha: versionMeta?.commitSha,
					repoUrl: detail.plugin?.repoUrl,
					cloudSecurityScore: versionMeta?.securityScore ?? detail.plugin?.securityScore,
				},
			};
		} catch (error) {
			logger.error("[plugins.installer] Marketplace download failed", {
				atFunction: "fetchFromMarketplace",
				slug,
				version,
				error,
			});
			return { ok: false, error: "Could not reach Nextpress Cloud Marketplace. Try again shortly." };
		}
	};

	const fetchFromGithub = async ({
		repoUrl,
		ref,
		githubToken,
	}: {
		repoUrl: string;
		ref?: string;
		githubToken?: string;
	}): Promise<{ ok: true; archiveBytes: Buffer; commitSha: string; normalizedUrl: string } | { ok: false; error: string }> => {
		const parsed = parseGithubRepoUrl(repoUrl);
		if (!parsed) {
			return { ok: false, error: "Enter a valid GitHub repository URL like https://github.com/owner/repo." };
		}

		const headers: Record<string, string> = {
			Accept: "application/vnd.github+json",
			"User-Agent": "Nextpress-Plugin-Installer/1.0",
		};
		if (githubToken && githubToken.trim().length > 0) {
			headers.Authorization = `Bearer ${githubToken.trim()}`;
		}

		try {
			const targetRef = ref?.trim() || "HEAD";
			const commitRes = await fetchImpl(
				`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/commits/${encodeURIComponent(targetRef)}`,
				{ headers },
			);
			if (commitRes.status === 401 || commitRes.status === 403) {
				return {
					ok: false,
					error: "GitHub refused access to this repository. For a private repository, provide a valid single-use GitHub token.",
				};
			}
			if (!commitRes.ok) {
				return { ok: false, error: "Could not find that GitHub repository or branch/tag." };
			}
			const commitBody = (await commitRes.json()) as { sha?: string };
			const commitSha = commitBody.sha;
			if (!commitSha || !/^[0-9a-f]{40}$/i.test(commitSha)) {
				return { ok: false, error: "Could not resolve an exact commit SHA for that GitHub repository." };
			}

			const tarballRes = await fetchImpl(
				`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/tarball/${commitSha}`,
				{ headers },
			);
			if (!tarballRes.ok) {
				return { ok: false, error: "Could not download plugin archive from GitHub." };
			}
			const archiveBytes = Buffer.from(await tarballRes.arrayBuffer());
			return { ok: true, archiveBytes, commitSha, normalizedUrl: parsed.normalizedUrl };
		} catch (error) {
			logger.error("[plugins.installer] Direct GitHub download failed", {
				atFunction: "fetchFromGithub",
				repoUrl: parsed.normalizedUrl,
				ref,
				error,
			});
			return { ok: false, error: "Could not connect to GitHub to download this plugin." };
		}
	};

	const moveDirAtomically = async (src: string, dest: string): Promise<void> => {
		await fs.mkdir(path.dirname(dest), { recursive: true });
		try {
			await fs.rename(src, dest);
		} catch {
			// Cross-device rename fallback (e.g. /tmp -> /app/external/plugins volume)
			await fs.cp(src, dest, { recursive: true });
			await fs.rm(src, { recursive: true, force: true });
		}
	};

	return {
		stageFromMarketplace: async ({ slug, version }) => {
			const fetched = await fetchFromMarketplace({ slug, version });
			if (!fetched.ok) return fetched;
			return stageArchive({
				archiveBytes: fetched.data.archiveBytes,
				stripLeadingFolder: false,
				source: "marketplace",
				marketplaceSlug: slug,
				repoUrl: fetched.data.repoUrl ?? null,
				commitSha: fetched.data.commitSha ?? null,
				expectedHash: fetched.data.expectedHash,
				cloudSecurityScore: fetched.data.cloudSecurityScore,
			});
		},

		stageFromGithubUrl: async ({ repoUrl, ref, githubToken }) => {
			const fetched = await fetchFromGithub({ repoUrl, ref, githubToken });
			if (!fetched.ok) return fetched;
			return stageArchive({
				archiveBytes: fetched.archiveBytes,
				stripLeadingFolder: true,
				source: "github_direct",
				marketplaceSlug: null,
				repoUrl: fetched.normalizedUrl,
				commitSha: fetched.commitSha,
			});
		},

		commitStagedInstall: async ({ stagingId }) => {
			const staged = stagedMap.get(stagingId);
			if (!staged) {
				return { ok: false, error: "This install preview has expired. Run preview again to install." };
			}

			const installPath = path.resolve(pluginsRootDir, staged.manifest.slug);
			if (!installPath.startsWith(`${path.resolve(pluginsRootDir)}${path.sep}`)) {
				return { ok: false, error: "Invalid plugin slug path." };
			}

			try {
				await fs.access(installPath);
				return { ok: false, error: `A plugin folder for "${staged.manifest.slug}" already exists.` };
			} catch {
				// Target does not exist yet — safe to install.
			}

			stagedMap.delete(stagingId);
			await moveDirAtomically(staged.stagingDir, installPath);

			const { stagingDir: _hidden, ...publicStaged } = staged;
			return {
				ok: true,
				installPath,
				staged: publicStaged,
				grantedCapabilities: grantedCapabilitiesFromManifest(staged.manifest),
			};
		},

		commitStagedUpdate: async ({
			stagingId,
			existingSlug,
			existingInstallPath,
			grantedCapabilities,
			approveExpandedCapabilities = false,
		}) => {
			const staged = stagedMap.get(stagingId);
			if (!staged) {
				return { ok: false, error: "This update preview has expired. Check for updates again." };
			}
			if (staged.manifest.slug !== existingSlug) {
				return {
					ok: false,
					error: `Update package slug "${staged.manifest.slug}" does not match installed plugin "${existingSlug}".`,
				};
			}

			const diff = diffPluginCapabilities({
				granted: grantedCapabilities,
				nextManifest: staged.manifest,
			});

			const { stagingDir: _hidden, ...publicStaged } = staged;
			if (diff.requiresReapproval && !approveExpandedCapabilities) {
				return {
					ok: true,
					status: "needs_approval",
					diff,
					staged: publicStaged,
				};
			}

			stagedMap.delete(stagingId);
			const backupPath = `${existingInstallPath}.prev-${Date.now()}`;
			await moveDirAtomically(existingInstallPath, backupPath);
			try {
				await moveDirAtomically(staged.stagingDir, existingInstallPath);
			} catch (error) {
				await moveDirAtomically(backupPath, existingInstallPath).catch(() => undefined);
				logger.error("[plugins.installer] Failed swapping updated plugin files", {
					atFunction: "commitStagedUpdate",
					existingSlug,
					error,
				});
				return { ok: false, error: "Could not swap the updated plugin files. Previous version kept." };
			}

			return {
				ok: true,
				status: "updated",
				installPath: existingInstallPath,
				backupPath,
				staged: publicStaged,
				grantedCapabilities: grantedCapabilitiesFromManifest(staged.manifest),
				diff,
			};
		},

		rollbackUpdate: async ({ installPath, backupPath }) => {
			const failedPath = `${installPath}.failed-${Date.now()}`;
			await moveDirAtomically(installPath, failedPath).catch(() => undefined);
			await moveDirAtomically(backupPath, installPath);
			await cleanupDir(failedPath);
		},

		removeBackupDir: async (backupPath) => {
			await cleanupDir(backupPath);
		},

		moveInstalledPluginToTrash: async ({ slug, installPath }) => {
			try {
				await fs.access(installPath);
			} catch {
				return;
			}
			await fs.mkdir(trashRootDir, { recursive: true });
			const trashDest = path.join(trashRootDir, `${slug}-${Date.now()}`);
			await moveDirAtomically(installPath, trashDest);
		},

		pingMarketplaceInstall: async ({ slug, version }) => {
			const cloudUrl = getCloudUrl();
			if (!cloudUrl) return;
			try {
				const instanceHash = crypto
					.createHash("sha256")
					.update(`${instanceSalt}:${slug}`)
					.digest("hex");
				await fetchImpl(`${cloudUrl}/api/marketplace/plugins/${encodeURIComponent(slug)}/install-ping`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ instanceHash, version }),
				});
			} catch {
				// Best-effort telemetry only; never fail install.
			}
		},

		cleanupExpiredStagings,
	};
}
