import type {
	PluginManifest,
	PluginScanReport,
	PluginSecurityScoreBreakdown,
	PluginSecurityScoreFactor,
	PluginSource,
} from "./types";

const MIN_SCORE = 1;
const MAX_SCORE = 10;
const AUTOMATED_CEILING = 6;
const WARNED_CEILING = 3;

export type SecurityScoreInput = {
	source: PluginSource;
	manifest: PluginManifest;
	scanReport: PluginScanReport;
	verifiedGithubOwner?: boolean;
	verifiedPublisher?: boolean;
	cleanReleaseHistory?: boolean;
	manualAuditPassed?: boolean;
};

/**
 * Computes a transparent 1 to 10 security score alongside plain-language factors.
 * Every plugin starts at 1; direct GitHub URL installs remain at 1 because they bypass Cloud verification.
 */
export function calculatePluginSecurityScore(input: SecurityScoreInput): PluginSecurityScoreBreakdown {
	const factors: PluginSecurityScoreFactor[] = [
		{ code: "BASE", delta: 1, reason: "Base score for all submitted plugins." },
	];

	if (input.source === "github_direct") {
		return {
			score: 1,
			factors: [
				{
					code: "DIRECT_REPO",
					delta: 1,
					reason: "Installed directly from a GitHub repository without Marketplace verification.",
				},
			],
		};
	}

	if (!input.scanReport.passed) {
		return {
			score: 1,
			factors: [
				{
					code: "SCAN_BLOCKED",
					delta: 1,
					reason: "Static security scan found blocking issues.",
				},
			],
		};
	}

	let score = 1;

	if (input.scanReport.warnings.length === 0) {
		score += 2;
		factors.push({ code: "CLEAN_SCAN", delta: 2, reason: "Static security scan passed with zero warnings." });
	} else {
		score += 1;
		factors.push({
			code: "SCAN_WITH_WARNINGS",
			delta: 1,
			reason: `Static security scan passed with ${input.scanReport.warnings.length} warning(s).`,
		});
	}

	if (input.verifiedGithubOwner || input.source === "builtin") {
		score += 1;
		factors.push({ code: "VERIFIED_OWNER", delta: 1, reason: "Repository ownership verified via GitHub." });
	}

	const hasWriteScope = input.manifest.capabilities.resources.some((item) => item.scope.endsWith(":write"));
	if (!hasWriteScope) {
		score += 1;
		factors.push({ code: "READ_ONLY_RESOURCES", delta: 1, reason: "Requests read-only or zero content permissions." });
	}

	const usesNetworkOrFs = input.manifest.capabilities.network.enabled || input.manifest.capabilities.fs.enabled;
	if (!usesNetworkOrFs) {
		score += 1;
		factors.push({ code: "NO_NETWORK_OR_FS", delta: 1, reason: "No outbound network or filesystem access requested." });
	}

	// Automated cap: warnings or high-risk capabilities limit automated ceiling to 3.
	if (input.scanReport.warnings.length > 0 || usesNetworkOrFs) {
		if (score > WARNED_CEILING) {
			const capDelta = WARNED_CEILING - score;
			score = WARNED_CEILING;
			factors.push({
				code: "RISK_CAP",
				delta: capDelta,
				reason: "Automated score capped at 3 because plugin requests network/filesystem access or has scan warnings.",
			});
		}
	} else if (score > AUTOMATED_CEILING) {
		score = AUTOMATED_CEILING;
	}

	// Trust-tier bonuses (7 to 10) require verified publisher history, audit, or first-party builtin status.
	if (input.verifiedPublisher && input.cleanReleaseHistory && input.scanReport.warnings.length === 0) {
		score = Math.min(8, score + 2);
		factors.push({
			code: "VERIFIED_PUBLISHER",
			delta: 2,
			reason: "Verified publisher with clean release history.",
		});
	}

	if (input.manualAuditPassed || input.source === "builtin") {
		const target = input.source === "builtin" ? 10 : Math.min(10, Math.max(score, 9));
		const boost = target - score;
		if (boost > 0) {
			score = target;
			factors.push({
				code: input.source === "builtin" ? "OFFICIAL_BUILTIN" : "MANUAL_AUDIT",
				delta: boost,
				reason:
					input.source === "builtin"
						? "Official plugin shipped with Nextpress."
						: "Passed manual security review.",
			});
		}
	}

	const bounded = Math.max(MIN_SCORE, Math.min(MAX_SCORE, Math.round(score)));
	return { score: bounded, factors };
}
