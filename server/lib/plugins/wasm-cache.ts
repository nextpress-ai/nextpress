import fs from "node:fs/promises";
import path from "node:path";

/**
 * Keeps already-downloaded pinned WASM runtimes (such as `wasmer/edgejs@=0.2.5`) usable offline.
 *
 * `@wasmer/sdk` stores the 89 MB runtime binaries under `<cacheDir>/cache-v1/packages/` and
 * revalidates tiny GraphQL metadata files under `<cacheDir>/cache-v1/registry/` after ~30 minutes.
 * When both the package binaries and registry JSON already exist locally, refreshing `unix_timestamp`
 * avoids unnecessary network calls and lets air-gapped or offline restarts boot immediately.
 */
export async function refreshLocalWasmRegistryCache(wasmCacheDir: string): Promise<boolean> {
	const packagesDir = path.join(wasmCacheDir, "cache-v1", "packages");
	const registryDir = path.join(wasmCacheDir, "cache-v1", "registry");

	try {
		const packageFiles = await fs.readdir(packagesDir);
		const hasBinaries = packageFiles.some((name) => name.endsWith(".bin"));
		if (!hasBinaries) return false;

		const registryFiles = await fs.readdir(registryDir);
		if (registryFiles.length === 0) return false;

		const nowSeconds = Math.floor(Date.now() / 1000);
		let refreshedCount = 0;

		for (const fileName of registryFiles) {
			const filePath = path.join(registryDir, fileName);
			try {
				const raw = await fs.readFile(filePath, "utf8");
				const parsed = JSON.parse(raw) as Record<string, unknown>;
				if (typeof parsed.unix_timestamp === "number" && nowSeconds - parsed.unix_timestamp > 60) {
					parsed.unix_timestamp = nowSeconds;
					await fs.writeFile(filePath, JSON.stringify(parsed), "utf8");
					refreshedCount += 1;
				}
			} catch {
				// Skip non-JSON or unreadable entries without failing startup.
			}
		}

		return refreshedCount >= 0;
	} catch {
		return false;
	}
}
