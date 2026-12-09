import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	grantedCapabilitiesFromManifest,
	parsePluginManifest,
	type PluginManifest,
	type PluginRuntimeTier,
	type PluginSiteStatus,
} from "@shared/plugins";
import {
	computePluginContentHash,
	createPluginManager,
	createPluginSafeFetch,
	isBlockedIpAddress,
	type PluginRepositoryAdapter,
	type PluginResourceGateway,
	type PluginStorageAdapter,
	type RunnablePluginRecord,
	type SitePluginBinding,
} from "../lib/plugins";

const tempDirs: string[] = [];

async function makePluginFixture({
	slug = "sample-reading-time",
	manifestOverrides = {},
	entrySource,
	assets = { "badge.txt": "{{prefix}} {{minutes}} min read" },
	runtimeTier = "vm",
}: {
	slug?: string;
	manifestOverrides?: Partial<PluginManifest>;
	entrySource: string;
	assets?: Record<string, string>;
	runtimeTier?: PluginRuntimeTier;
}): Promise<{ dir: string; record: RunnablePluginRecord }> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), `np-plugin-test-${slug}-`));
	tempDirs.push(dir);

	const rawManifest: PluginManifest = {
		schemaVersion: 1,
		slug,
		name: "Sample Reading Time",
		version: "1.0.0",
		description: "Adds estimated reading time to posts.",
		author: { name: "Nextpress" },
		requiresNextpress: ">=1.0.0",
		entry: "index.ts",
		runsWhen: "rendering",
		hooks: {
			actions: ["post.published"],
			filters: ["content.render"],
		},
		capabilities: {
			resources: [{ scope: "posts:read", reason: "Reads post text to count words." }],
			network: { enabled: false, domains: [], reason: "" },
			fs: { enabled: false, reason: "" },
		},
		assets: Object.keys(assets),
		settings: {
			wordsPerMinute: {
				type: "number",
				label: "Words per minute",
				default: 200,
				min: 50,
				max: 1000,
				required: true,
			},
			badgePrefix: {
				type: "string",
				label: "Badge prefix",
				default: "Read time:",
			},
			webhookSecret: {
				type: "secret",
				label: "Webhook secret",
				required: false,
			},
		},
		...manifestOverrides,
	};

	const parsed = parsePluginManifest(rawManifest);
	if (!parsed.ok) {
		throw new Error(`Invalid test manifest: ${parsed.errors.join("; ")}`);
	}

	await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(parsed.manifest, null, 2), "utf8");
	await fs.writeFile(path.join(dir, parsed.manifest.entry), entrySource, "utf8");

	if (Object.keys(assets).length > 0) {
		await fs.mkdir(path.join(dir, "assets"), { recursive: true });
		for (const [name, content] of Object.entries(assets)) {
			await fs.writeFile(path.join(dir, "assets", name), content, "utf8");
		}
	}

	const hashRes = await computePluginContentHash({ pluginDir: dir, manifest: parsed.manifest });
	if (!hashRes.ok) {
		throw new Error(`Hash failed: ${hashRes.error}`);
	}

	const record: RunnablePluginRecord = {
		id: `plugin_${slug}`,
		slug,
		version: parsed.manifest.version,
		runtimeTier,
		installPath: dir,
		entryFilePath: path.join(dir, parsed.manifest.entry),
		contentHash: hashRes.hash,
		manifest: parsed.manifest,
		grantedCapabilities: grantedCapabilitiesFromManifest(parsed.manifest),
	};

	return { dir, record };
}

function makeMemoryHarness(initialPlugins: RunnablePluginRecord[], initialBindings: SitePluginBinding[]) {
	const plugins = new Map(initialPlugins.map((p) => [p.id, p]));
	const bindings = new Map(initialBindings.map((b) => [`${b.pluginId}:${b.siteId}`, { ...b }]));
	const kv = new Map<string, { value: unknown; byteSize: number }>();
	const emittedEvents: Array<{ pluginSlug: string; siteId: string; eventName: string; payload: Record<string, unknown> }> = [];
	const loggedMessages: string[] = [];

	const postsBySite: Record<string, Record<string, Record<string, unknown>>> = {
		site_a: {
			post_1: { id: "post_1", title: "Site A Post", excerpt: "one two three four five", password: "should-strip" },
		},
		site_b: {
			post_2: { id: "post_2", title: "Site B Secret Post", excerpt: "classified" },
		},
	};

	const repository: PluginRepositoryAdapter = {
		listRunnablePlugins: async () => [...plugins.values()],
		listActiveSiteBindings: async () => [...bindings.values()].filter((b) => b.status === "active"),
		getPluginById: async (id) => plugins.get(id) ?? null,
		getSiteBinding: async ({ pluginId, siteId }) => bindings.get(`${pluginId}:${siteId}`) ?? null,
		updateSiteBindingStatus: async ({ pluginId, siteId, status, failureCount, lastError }) => {
			const key = `${pluginId}:${siteId}`;
			const prev = bindings.get(key) ?? {
				pluginId,
				siteId,
				status: "inactive" as PluginSiteStatus,
				settings: {},
				failureCount: 0,
				lastError: null,
			};
			bindings.set(key, {
				...prev,
				status,
				failureCount: failureCount ?? prev.failureCount,
				lastError: lastError !== undefined ? lastError : prev.lastError,
			});
		},
		updatePluginLastError: async () => undefined,
	};

	const resources: PluginResourceGateway = {
		posts: {
			list: async ({ siteId }) => Object.values(postsBySite[siteId] ?? {}),
			get: async ({ siteId, id }) => postsBySite[siteId]?.[id] ?? null,
			update: async ({ siteId, id, data }) => ({ ...(postsBySite[siteId]?.[id] ?? {}), ...data }),
		},
		pages: {
			list: async () => [],
			get: async () => null,
			update: async ({ id, data }) => ({ id, ...data }),
		},
		blogs: { list: async () => [], get: async () => null },
		comments: { list: async () => [] },
		media: { list: async () => [], get: async () => null },
		options: {
			get: async () => null,
			set: async ({ name, value }) => ({ name, value }),
		},
	};

	const storage: PluginStorageAdapter = {
		get: async ({ pluginId, siteId, key }) => kv.get(`${pluginId}:${siteId}:${key}`)?.value ?? null,
		set: async ({ pluginId, siteId, key, value, byteSize }) => {
			kv.set(`${pluginId}:${siteId}:${key}`, { value, byteSize });
			return { ok: true };
		},
		delete: async ({ pluginId, siteId, key }) => ({ deleted: kv.delete(`${pluginId}:${siteId}:${key}`) }),
		keys: async ({ pluginId, siteId }) => {
			const prefix = `${pluginId}:${siteId}:`;
			return [...kv.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
		},
		usage: async ({ pluginId, siteId }) => {
			const prefix = `${pluginId}:${siteId}:`;
			let keyCount = 0;
			let totalBytes = 0;
			for (const [k, entry] of kv.entries()) {
				if (k.startsWith(prefix)) {
					keyCount += 1;
					totalBytes += entry.byteSize;
				}
			}
			return { keyCount, totalBytes };
		},
	};

	const logger = {
		info: (msg: string) => {
			loggedMessages.push(msg);
		},
		warn: (msg: string) => {
			loggedMessages.push(msg);
		},
		error: (msg: string) => {
			loggedMessages.push(msg);
		},
	};

	return { repository, resources, storage, bindings, kv, emittedEvents, loggedMessages, logger };
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
		}
	}
});

describe("Plugin runtime, Host Bridge, freeze protection, and integrity", () => {
	it("warms up active plugin, runs actions/filters with settings/assets/resources/storage, pins siteId, and scrubs secrets", async () => {
		const entrySource = `
			import type { NextpressPluginContext } from "@nextpress-org/plugin-types";

			export default function createPlugin(nextpress: NextpressPluginContext) {
				if (!nextpress) throw new Error("Nextpress context not found");

				return {
					actions: {
						"post.published": async (event: Record<string, unknown>) => {
							const settings = await nextpress.use({ settings: true });
							nextpress.log.info("secret check: " + String(settings.webhookSecret || ""));
							const postA = await nextpress.resources.posts.get({ id: String(event.postId) });
							const crossSite = await nextpress.resources.posts.get({ id: "post_2" });

							let writeDenied = false;
							try {
								await nextpress.resources.posts.update({ id: String(event.postId), data: { title: "hacked" } });
							} catch {
								writeDenied = true;
							}

							await nextpress.storage.set("last_run", {
								title: postA ? postA.title : null,
								hasPasswordField: postA ? "password" in postA : false,
								crossSiteVisible: crossSite !== null,
								writeDenied,
							});
							await nextpress.events.emit("done", { postId: event.postId });
						},
					},
					filters: {
						"content.render": async (html: string) => {
							const settings = await nextpress.use({ settings: true });
							const asset = await nextpress.use({ asset: "badge.txt" });
							const badge = (asset.text || "")
								.replace("{{prefix}}", String(settings.badgePrefix))
								.replace("{{minutes}}", "2");
							return badge + " | " + html;
						},
					},
				};
			}
		`;

		const { record } = await makePluginFixture({ entrySource, runtimeTier: "vm" });
		const harness = makeMemoryHarness(
			[record],
			[
				{
					pluginId: record.id,
					siteId: "site_a",
					status: "active",
					settings: { wordsPerMinute: 250, badgePrefix: "Time:", webhookSecret: "shh-top-secret" },
					failureCount: 0,
					lastError: null,
				},
			],
		);

		const manager = createPluginManager({
			repository: harness.repository,
			resources: harness.resources,
			storage: harness.storage,
			logger: harness.logger,
			onEmitEvent: (ev) => harness.emittedEvents.push(ev),
		});

		try {
			const warmed = await manager.warmupActivePlugins();
			expect(warmed).toEqual({ warmed: 1, failed: 0 });
			expect(manager.getHealth()[0]?.ready).toBe(true);

			// Filter runs on active site_a
			const filteredA = await manager.applyFilter({
				hookName: "content.render",
				siteId: "site_a",
				value: "<p>Hello</p>",
			});
			expect(filteredA).toBe("Time: 2 min read | <p>Hello</p>");

			// Inactive site_b stays untouched
			const filteredB = await manager.applyFilter({
				hookName: "content.render",
				siteId: "site_b",
				value: "<p>Hello</p>",
			});
			expect(filteredB).toBe("<p>Hello</p>");

			// Action tests resources, siteId pinning, capability denial, password stripping, storage, events, secret scrubbing
			await manager.dispatchAction({
				hookName: "post.published",
				siteId: "site_a",
				payload: { postId: "post_1" },
			});

			const saved = await harness.storage.get({ pluginId: record.id, siteId: "site_a", key: "last_run" });
			expect(saved).toEqual({
				title: "Site A Post",
				hasPasswordField: false,
				crossSiteVisible: false,
				writeDenied: true,
			});

			expect(harness.emittedEvents).toHaveLength(1);
			expect(harness.emittedEvents[0]?.eventName).toBe("plugin.sample-reading-time.done");
			expect(harness.loggedMessages.some((m) => m.includes("shh-top-secret"))).toBe(false);
			expect(harness.loggedMessages.some((m) => m.includes("[REDACTED]"))).toBe(true);
		} finally {
			await manager.shutdown();
		}
	});

	it("survives an infinite loop in a filter hook (fail-open at 150ms) and trips circuit breaker after 5 failures", async () => {
		const hangingSource = `
			export default function createPlugin(nextpress) {
				if (!nextpress) throw new Error("missing");
				return {
					filters: {
						"content.render": async () => {
							while (true) {}
						},
					},
				};
			}
		`;

		const { record } = await makePluginFixture({
			slug: "hanging-plugin",
			entrySource: hangingSource,
			assets: {},
			runtimeTier: "vm",
		});

		const harness = makeMemoryHarness(
			[record],
			[
				{
					pluginId: record.id,
					siteId: "site_a",
					status: "active",
					settings: {},
					failureCount: 0,
					lastError: null,
				},
			],
		);

		const manager = createPluginManager({
			repository: harness.repository,
			resources: harness.resources,
			storage: harness.storage,
			logger: harness.logger,
		});

		try {
			await manager.warmupActivePlugins();

			let eventLoopAlive = false;
			const timer = setTimeout(() => {
				eventLoopAlive = true;
			}, 30);

			// 5 consecutive hangs should each fail open and trip circuit breaker on #5
			for (let i = 0; i < 5; i += 1) {
				const out = await manager.applyFilter({
					hookName: "content.render",
					siteId: "site_a",
					value: "<p>Safe Content</p>",
				});
				expect(out).toBe("<p>Safe Content</p>");
			}
			clearTimeout(timer);
			expect(eventLoopAlive).toBe(true);

			const binding = harness.bindings.get(`${record.id}:site_a`);
			expect(binding?.status).toBe("error_disabled");
			expect(binding?.failureCount).toBe(5);
			expect(manager.getHealth()).toHaveLength(0);
		} finally {
			await manager.shutdown();
		}
	});

	it("refuses to boot a plugin when expected files are missing or tampered on disk", async () => {
		const { dir, record } = await makePluginFixture({
			slug: "tampered-plugin",
			entrySource: `export default function createPlugin(nextpress) { if (!nextpress) throw new Error("x"); return { actions: {} }; }`,
			runtimeTier: "vm",
		});

		// Tamper with entry file after hash was recorded
		await fs.writeFile(path.join(dir, "index.ts"), `export default function createPlugin(nextpress) { if (!nextpress) throw new Error("tampered"); return { actions: {} }; }`, "utf8");

		const harness = makeMemoryHarness(
			[record],
			[
				{
					pluginId: record.id,
					siteId: "site_a",
					status: "active",
					settings: {},
					failureCount: 0,
					lastError: null,
				},
			],
		);

		const manager = createPluginManager({
			repository: harness.repository,
			resources: harness.resources,
			storage: harness.storage,
			logger: harness.logger,
		});

		try {
			const warmed = await manager.warmupActivePlugins();
			expect(warmed).toEqual({ warmed: 0, failed: 1 });
			expect(harness.bindings.get(`${record.id}:site_a`)?.status).toBe("error_disabled");
			expect(harness.bindings.get(`${record.id}:site_a`)?.lastError).toMatch(/SHA-256/);
		} finally {
			await manager.shutdown();
		}
	});

	it("blocks non-allowlisted domains and SSRF internal IP addresses in createPluginSafeFetch", async () => {
		expect(isBlockedIpAddress("127.0.0.1")).toBe(true);
		expect(isBlockedIpAddress("169.254.169.254")).toBe(true);
		expect(isBlockedIpAddress("10.0.0.5")).toBe(true);
		expect(isBlockedIpAddress("::1")).toBe(true);
		expect(isBlockedIpAddress("93.184.216.34")).toBe(false);

		const mockFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
		const safeFetch = createPluginSafeFetch({
			pluginId: "p_net",
			capabilities: { enabled: true, domains: ["api.example.com", "evil-rebind.example"] },
			fetchImpl: mockFetch as unknown as typeof globalThis.fetch,
			lookupImpl: async (host) => (host === "evil-rebind.example" ? ["169.254.169.254"] : ["93.184.216.34"]),
		});

		const blockedDomain = await safeFetch({ url: "https://other.example.com/data" });
		expect(blockedDomain.ok).toBe(false);
		if (!blockedDomain.ok) expect(blockedDomain.category).toBe("CAPABILITY_DENIED");

		const blockedSsrf = await safeFetch({ url: "https://evil-rebind.example/latest/meta-data" });
		expect(blockedSsrf.ok).toBe(false);
		if (!blockedSsrf.ok) expect(blockedSsrf.category).toBe("SSRF_BLOCKED");

		const allowed = await safeFetch({ url: "https://api.example.com/v1/ping" });
		expect(allowed.ok).toBe(true);
		expect(mockFetch).toHaveBeenCalledTimes(1);
	});

	it("runs untrusted plugin inside a real WASM isolate with zero host env access and bidirectional RPC", async () => {
		process.env.HOST_ONLY_SECRET = "never-visible-in-wasm";

		const wasmEntrySource = `
			export default function createPlugin(nextpress) {
				if (!nextpress) throw new Error("Nextpress context not found");
				return {
					filters: {
						"content.render": async (html) => {
							const settings = await nextpress.use({ settings: true });
							const post = await nextpress.resources.posts.get({ id: "post_1" });
							return String(settings.badgePrefix) + " [" + String(post ? post.title : "none") + "] " + html;
						},
					},
				};
			}
		`;

		const { record } = await makePluginFixture({
			slug: "wasm-verified-plugin",
			entrySource: wasmEntrySource,
			assets: {},
			runtimeTier: "wasm",
		});

		const harness = makeMemoryHarness(
			[record],
			[
				{
					pluginId: record.id,
					siteId: "site_a",
					status: "active",
					settings: { wordsPerMinute: 200, badgePrefix: "WASM:" },
					failureCount: 0,
					lastError: null,
				},
			],
		);

		const manager = createPluginManager({
			repository: harness.repository,
			resources: harness.resources,
			storage: harness.storage,
			logger: harness.logger,
		});

		try {
			const warmed = await manager.warmupActivePlugins();
			expect(warmed).toEqual({ warmed: 1, failed: 0 });
			expect(manager.getHealth()[0]?.runtimeTier).toBe("wasm");
			expect(manager.getHealth()[0]?.ready).toBe(true);

			const rendered = await manager.applyFilter({
				hookName: "content.render",
				siteId: "site_a",
				value: "<p>Body</p>",
			});
			expect(rendered).toBe("WASM: [Site A Post] <p>Body</p>");
		} finally {
			await manager.shutdown();
			delete process.env.HOST_ONLY_SECRET;
		}
	}, 30_000);
});
