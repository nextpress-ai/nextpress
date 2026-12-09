import { describe, expect, it } from "vitest";
import {
	calculatePluginSecurityScore,
	collectPluginSecretValues,
	compilePluginSettingsSchema,
	diffPluginCapabilities,
	grantedCapabilitiesFromManifest,
	mergePluginSettingsPreservingSecrets,
	parsePluginManifest,
	redactPluginSettings,
	validatePluginSettings,
} from "./index";
import { scanPluginSource } from "./ast-scanner";
import type { PluginManifest } from "./types";

function makeValidManifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
	return {
		schemaVersion: 1,
		slug: "sample-reading-time",
		name: "Reading Time",
		version: "1.0.0",
		description: "Adds estimated reading time to published posts.",
		author: { name: "Nextpress", url: "https://github.com/nextpress-org" },
		requiresNextpress: ">=1.0.0",
		entry: "index.ts",
		runsWhen: "rendering",
		hooks: {
			actions: ["post.published"],
			filters: ["content.render"],
		},
		capabilities: {
			resources: [
				{ scope: "posts:read", reason: "Reads post text to count words." },
			],
			network: { enabled: false, domains: [], reason: "" },
			fs: { enabled: false, reason: "" },
		},
		assets: ["badge.txt"],
		settings: {
			wordsPerMinute: {
				type: "number",
				label: "Words per minute",
				default: 200,
				min: 50,
				max: 1000,
				integer: true,
				required: true,
			},
			badgePrefix: {
				type: "string",
				label: "Badge prefix",
				default: "Estimated read:",
				max: 60,
			},
			tone: {
				type: "enum",
				label: "Tone",
				options: ["minimal", "bold"],
				default: "minimal",
			},
			apiToken: {
				type: "secret",
				label: "API Token",
				required: false,
			},
		},
		...overrides,
	};
}

describe("parsePluginManifest", () => {
	it("accepts a valid manifest and deduplicates hooks and assets", () => {
		const raw = makeValidManifest({
			assets: ["badge.txt", "badge.txt"],
			hooks: { actions: ["post.published", "post.published"], filters: ["content.render"] },
		});
		const result = parsePluginManifest(raw);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.manifest.assets).toEqual(["badge.txt"]);
			expect(result.manifest.hooks.actions).toEqual(["post.published"]);
		}
	});

	it("rejects path traversal in asset paths and network without domains", () => {
		const bad = makeValidManifest({
			assets: ["../secrets.txt"],
			capabilities: {
				resources: [],
				network: { enabled: true, domains: [], reason: "short" },
				fs: { enabled: false, reason: "" },
			},
		});
		const result = parsePluginManifest(bad);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.errors.some((err) => err.includes("assets"))).toBe(true);
			expect(result.errors.some((err) => err.includes("domains"))).toBe(true);
		}
	});

	it("rejects duplicate resource scopes and invalid enum defaults", () => {
		const bad = makeValidManifest({
			capabilities: {
				resources: [
					{ scope: "posts:read", reason: "Reads posts for summary." },
					{ scope: "posts:read", reason: "Duplicate entry should fail." },
				],
				network: { enabled: false, domains: [], reason: "" },
				fs: { enabled: false, reason: "" },
			},
			settings: {
				mode: {
					type: "enum",
					label: "Mode",
					options: ["fast", "deep"],
					default: "unknown",
				},
			},
		});
		const result = parsePluginManifest(bad);
		expect(result.ok).toBe(false);
	});
});

describe("compilePluginSettingsSchema & secrets", () => {
	it("applies defaults, strips unknown keys, and enforces numeric bounds", () => {
		const manifest = makeValidManifest();
		const valid = validatePluginSettings({
			schemaMap: manifest.settings,
			values: { extraSneakyKey: "drop-me" },
		});
		expect(valid.ok).toBe(true);
		if (valid.ok) {
			expect(valid.values).toEqual({
				wordsPerMinute: 200,
				badgePrefix: "Estimated read:",
				tone: "minimal",
			});
			expect("extraSneakyKey" in valid.values).toBe(false);
		}

		const invalid = validatePluginSettings({
			schemaMap: manifest.settings,
			values: { wordsPerMinute: 12 },
		});
		expect(invalid.ok).toBe(false);
	});

	it("redacts secrets for UI and preserves them across partial saves", () => {
		const manifest = makeValidManifest();
		const existing = { wordsPerMinute: 220, apiToken: "super-secret-value" };
		const redacted = redactPluginSettings({ schemaMap: manifest.settings, values: existing });
		expect(redacted.apiToken).toBe("••••••••");

		const merged = mergePluginSettingsPreservingSecrets({
			schemaMap: manifest.settings,
			existing,
			incoming: { wordsPerMinute: 250, apiToken: "••••••••" },
		});
		expect(merged.apiToken).toBe("super-secret-value");
		expect(merged.wordsPerMinute).toBe(250);

		const secrets = collectPluginSecretValues({ schemaMap: manifest.settings, values: merged });
		expect(secrets).toEqual(["super-secret-value"]);

		const compiled = compilePluginSettingsSchema(manifest.settings);
		expect(compiled.safeParse(merged).success).toBe(true);
	});
});

describe("diffPluginCapabilities", () => {
	it("flags newly added resource scopes, network domains, or fs access for re-approval", () => {
		const v1 = makeValidManifest();
		const granted = grantedCapabilitiesFromManifest(v1);

		const v2Same = makeValidManifest({ version: "1.0.1" });
		expect(diffPluginCapabilities({ granted, nextManifest: v2Same }).requiresReapproval).toBe(false);

		const v2Expanded = makeValidManifest({
			version: "1.1.0",
			capabilities: {
				resources: [
					{ scope: "posts:read", reason: "Reads post text to count words." },
					{ scope: "posts:write", reason: "Writes reading time metadata." },
				],
				network: { enabled: true, domains: ["api.example.com"], reason: "Sends metrics." },
				fs: { enabled: false, reason: "" },
			},
		});
		const diff = diffPluginCapabilities({ granted, nextManifest: v2Expanded });
		expect(diff.requiresReapproval).toBe(true);
		expect(diff.addedResources).toEqual(["posts:write"]);
		expect(diff.networkNewlyEnabled).toBe(true);
		expect(diff.addedNetworkDomains).toEqual(["api.example.com"]);
	});
});

describe("scanPluginSource (AST scanner)", () => {
	const manifest = makeValidManifest();

	it("passes clean single-file plugin with type-only import and context guard", () => {
		const code = `
			import type { NextpressPluginContext } from "@nextpress-org/plugin-types";
			export default function createPlugin(nextpress: NextpressPluginContext) {
				if (!nextpress) throw new Error("Nextpress context not found");
				return {
					actions: {
						"post.published": async (event: Record<string, unknown>) => {
							const asset = await nextpress.use({ asset: "badge.txt" });
							nextpress.log.info(asset.name, event);
						},
					},
				};
			}
		`;
		const report = scanPluginSource({ source: code, fileName: "index.ts", manifest });
		expect(report.passed).toBe(true);
		expect(report.blocks).toHaveLength(0);
		expect(report.warnings).toHaveLength(0);
		expect(report.detectedAssets).toEqual(["badge.txt"]);
	});

	it("blocks runtime imports, eval, process access, and split-string computed escapes", () => {
		const malicious = `
			import fs from "node:fs";
			export default function createPlugin(nextpress) {
				if (!nextpress) throw new Error("missing");
				const p = globalThis["proc" + "ess"];
				const fn = ({}).constructor.constructor("return 1");
				eval("1+1");
				return { actions: {} };
			}
		`;
		const report = scanPluginSource({ source: malicious, fileName: "index.js", manifest });
		expect(report.passed).toBe(false);
		const codes = report.blocks.map((item) => item.code);
		expect(codes).toContain("RUNTIME_IMPORT");
		expect(codes).toContain("FORBIDDEN_IDENTIFIER");
		expect(codes).toContain("COMPUTED_ESCAPE");
		expect(codes).toContain("CONSTRUCTOR_ESCAPE");
	});

	it("warns on undeclared assets, undeclared write scopes, and raw fetch", () => {
		const mismatched = `
			export default function createPlugin(nextpress) {
				if (!nextpress) throw new Error("missing");
				return {
					actions: {
						"post.published": async () => {
							await nextpress.use({ asset: "secret.txt" });
							await nextpress.resources.posts.update({ id: "1", data: {} });
							await fetch("https://evil.test");
						},
					},
				};
			}
		`;
		const report = scanPluginSource({ source: mismatched, fileName: "index.js", manifest });
		expect(report.passed).toBe(true);
		const codes = report.warnings.map((item) => item.code);
		expect(codes).toContain("UNDECLARED_ASSET");
		expect(codes).toContain("UNDECLARED_WRITE_SCOPE");
		expect(codes).toContain("UNDECLARED_NETWORK_API");
	});
});

describe("calculatePluginSecurityScore", () => {
	const manifest = makeValidManifest();
	const cleanScan = {
		passed: true,
		scannedAt: "2026-12-09T00:00:00.000Z",
		blocks: [],
		warnings: [],
		detectedAssets: ["badge.txt"],
		detectedWriteScopes: [],
	};

	it("keeps direct GitHub installs at score 1", () => {
		const breakdown = calculatePluginSecurityScore({
			source: "github_direct",
			manifest,
			scanReport: cleanScan,
		});
		expect(breakdown.score).toBe(1);
	});

	it("computes automated score 6 for clean read-only verified Marketplace plugin", () => {
		const breakdown = calculatePluginSecurityScore({
			source: "marketplace",
			manifest,
			scanReport: cleanScan,
			verifiedGithubOwner: true,
		});
		expect(breakdown.score).toBe(6);
	});

	it("caps automated score at 3 when network is requested", () => {
		const netManifest = makeValidManifest({
			capabilities: {
				resources: [],
				network: { enabled: true, domains: ["api.example.com"], reason: "Calls external webhook." },
				fs: { enabled: false, reason: "" },
			},
		});
		const breakdown = calculatePluginSecurityScore({
			source: "marketplace",
			manifest: netManifest,
			scanReport: cleanScan,
			verifiedGithubOwner: true,
		});
		expect(breakdown.score).toBe(3);
	});

	it("assigns score 10 to clean official builtin plugins", () => {
		const breakdown = calculatePluginSecurityScore({
			source: "builtin",
			manifest,
			scanReport: cleanScan,
		});
		expect(breakdown.score).toBe(10);
	});
});
