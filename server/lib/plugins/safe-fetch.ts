import dns from "node:dns/promises";
import net from "node:net";
import {
	PLUGIN_LIMITS,
	type PluginFetchInit,
	type PluginFetchResponse,
	type PluginGrantedCapabilities,
} from "@shared/plugins";

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const MAX_REDIRECTS = 3;

/** Returns true if an IPv4 or IPv6 address belongs to loopback, private LAN, or link-local/metadata ranges. */
export function isBlockedIpAddress(ip: string): boolean {
	const normalized = ip.trim().toLowerCase();
	if (net.isIPv4(normalized)) {
		const parts = normalized.split(".").map(Number);
		const [a, b] = parts;
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
		if (a >= 224) return true;
		return false;
	}
	if (net.isIPv6(normalized)) {
		if (normalized === "::1" || normalized === "::") return true;
		if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
		if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
			return true;
		}
		if (normalized.startsWith("::ffff:")) {
			return isBlockedIpAddress(normalized.slice("::ffff:".length));
		}
		return false;
	}
	return true;
}

export type PluginSafeFetchResult =
	| { ok: true; response: PluginFetchResponse }
	| { ok: false; error: string; category: string };

export type PluginSafeFetch = (params: {
	url: string;
	init?: PluginFetchInit;
}) => Promise<PluginSafeFetchResult>;

/**
 * Host-proxied HTTP client for plugins.
 * Enforces explicit domain allowlist, DNS SSRF blocking, per-minute rate limit, redirect validation, and response size cap.
 */
export function createPluginSafeFetch({
	pluginId,
	capabilities,
	fetchImpl = globalThis.fetch.bind(globalThis),
	lookupImpl = async (hostname: string) => {
		const records = await dns.lookup(hostname, { all: true });
		return records.map((record) => record.address);
	},
}: {
	pluginId: string;
	capabilities: PluginGrantedCapabilities["network"];
	fetchImpl?: typeof globalThis.fetch;
	lookupImpl?: (hostname: string) => Promise<string[]>;
}): PluginSafeFetch {
	const allowedDomains = new Set(capabilities.domains.map((domain) => domain.toLowerCase()));
	let minuteWindowStart = Date.now();
	let requestsInWindow = 0;

	const validateUrl = async (rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; error: string; category: string }> => {
		let parsed: URL;
		try {
			parsed = new URL(rawUrl);
		} catch {
			return { ok: false, error: "Invalid request URL.", category: "INVALID_INPUT" };
		}

		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
			return { ok: false, error: "Only http and https URLs are allowed.", category: "CAPABILITY_DENIED" };
		}

		const host = parsed.hostname.toLowerCase();
		if (!allowedDomains.has(host)) {
			return {
				ok: false,
				error: `Domain "${host}" is not in this plugin's approved network allowlist.`,
				category: "CAPABILITY_DENIED",
			};
		}

		if (net.isIP(host)) {
			if (isBlockedIpAddress(host)) {
				return { ok: false, error: "Blocked private or internal network address.", category: "SSRF_BLOCKED" };
			}
			return { ok: true, url: parsed };
		}

		try {
			const addresses = await lookupImpl(host);
			if (addresses.length === 0 || addresses.some((addr) => isBlockedIpAddress(addr))) {
				return { ok: false, error: "Target hostname resolves to a blocked internal address.", category: "SSRF_BLOCKED" };
			}
		} catch (error) {
			console.error("[plugins.safeFetch] DNS lookup failed", {
				atFunction: "createPluginSafeFetch.validateUrl",
				pluginId,
				host,
				error,
			});
			return { ok: false, error: "Could not resolve target hostname.", category: "NETWORK_ERROR" };
		}

		return { ok: true, url: parsed };
	};

	const readBoundedText = async (response: Response): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
		if (!response.body) {
			return { ok: true, text: "" };
		}
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let totalBytes = 0;

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			totalBytes += value.byteLength;
			if (totalBytes > PLUGIN_LIMITS.MAX_FETCH_RESPONSE_BYTES) {
				await reader.cancel().catch(() => undefined);
				return { ok: false, error: "Response body exceeded the 512 KB plugin limit." };
			}
			chunks.push(value);
		}

		const merged = new Uint8Array(totalBytes);
		let offset = 0;
		for (const chunk of chunks) {
			merged.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return { ok: true, text: new TextDecoder("utf-8", { fatal: false }).decode(merged) };
	};

	return async ({ url, init }) => {
		if (!capabilities.enabled) {
			return {
				ok: false,
				error: "Network access is disabled for this plugin.",
				category: "CAPABILITY_DENIED",
			};
		}

		const now = Date.now();
		if (now - minuteWindowStart >= 60_000) {
			minuteWindowStart = now;
			requestsInWindow = 0;
		}
		if (requestsInWindow >= PLUGIN_LIMITS.MAX_FETCH_PER_MINUTE) {
			return {
				ok: false,
				error: "Plugin exceeded its outbound network rate limit.",
				category: "RATE_LIMITED",
			};
		}
		requestsInWindow += 1;

		const method = (init?.method ?? "GET").toUpperCase();
		if (!ALLOWED_METHODS.has(method)) {
			return { ok: false, error: `HTTP method "${method}" is not supported.`, category: "INVALID_INPUT" };
		}

		let currentUrl = url;
		for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
			const checked = await validateUrl(currentUrl);
			if (!checked.ok) return checked;

			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), PLUGIN_LIMITS.RPC_TIMEOUT_MS);

			try {
				const res = await fetchImpl(checked.url.toString(), {
					method,
					headers: init?.headers,
					body: method === "GET" || method === "HEAD" ? undefined : init?.body,
					redirect: "manual",
					signal: controller.signal,
				});

				if (res.status >= 300 && res.status < 400) {
					const location = res.headers.get("location");
					if (!location) {
						return { ok: false, error: "Redirect response missing Location header.", category: "NETWORK_ERROR" };
					}
					if (hop === MAX_REDIRECTS) {
						return { ok: false, error: "Too many HTTP redirects.", category: "NETWORK_ERROR" };
					}
					currentUrl = new URL(location, checked.url).toString();
					continue;
				}

				const body = await readBoundedText(res);
				if (!body.ok) {
					return { ok: false, error: body.error, category: "BUDGET_EXCEEDED" };
				}

				const headers: Record<string, string> = {};
				res.headers.forEach((value, key) => {
					if (key.toLowerCase() !== "set-cookie") {
						headers[key] = value;
					}
				});

				return {
					ok: true,
					response: {
						status: res.status,
						ok: res.ok,
						headers,
						text: body.text,
					},
				};
			} catch (error) {
				const isAbort = error instanceof Error && error.name === "AbortError";
				console.error("[plugins.safeFetch] Request failed", {
					atFunction: "createPluginSafeFetch",
					pluginId,
					url: currentUrl,
					error,
				});
				return {
					ok: false,
					error: isAbort ? "External request timed out." : "External network request failed.",
					category: isAbort ? "TIMEOUT" : "NETWORK_ERROR",
				};
			} finally {
				clearTimeout(timer);
			}
		}

		return { ok: false, error: "Too many HTTP redirects.", category: "NETWORK_ERROR" };
	};
}
