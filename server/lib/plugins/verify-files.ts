import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import {
	PLUGIN_LIMITS,
	parsePluginManifest,
	type PluginManifest,
} from "@shared/plugins";

const ALLOWED_ROOT_FILES = new Set(["manifest.json", "index.js", "index.ts", ".compiled.js", "README.md", "LICENSE"]);

export type DiskVerifyResult =
	| {
			ok: true;
			manifest: PluginManifest;
			entrySource: string;
			compiledJsPath: string;
			compiledJsSource: string;
			contentHash: string;
	  }
	| {
			ok: false;
			error: string;
			code: "MISSING_FILE" | "INVALID_MANIFEST" | "HASH_MISMATCH" | "FORBIDDEN_FILE" | "SIZE_EXCEEDED" | "TRANSPILE_FAILED";
	  };

/**
 * Transpiles a single-file TypeScript plugin entry (`index.ts`) into plain ES2022 JavaScript.
 * Strips type-only imports (`import type ...`) and emits zero external helpers.
 */
export function transpilePluginTypeScript({
	source,
	fileName = "index.ts",
}: {
	source: string;
	fileName?: string;
}): { ok: true; js: string } | { ok: false; error: string } {
	const result = ts.transpileModule(source, {
		fileName,
		reportDiagnostics: true,
		compilerOptions: {
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
			isolatedModules: true,
			removeComments: false,
		},
	});

	const errors = (result.diagnostics ?? []).filter((diag) => diag.category === ts.DiagnosticCategory.Error);
	if (errors.length > 0) {
		const message = errors
			.map((diag) => ts.flattenDiagnosticMessageText(diag.messageText, "\n"))
			.join("; ");
		return { ok: false, error: `TypeScript syntax error: ${message}` };
	}

	return { ok: true, js: result.outputText };
}

/**
 * Computes a deterministic SHA-256 hash covering `manifest.json`, the plugin entry file,
 * and every declared file under `assets/` sorted by path.
 */
export async function computePluginContentHash({
	pluginDir,
	manifest,
}: {
	pluginDir: string;
	manifest: PluginManifest;
}): Promise<{ ok: true; hash: string } | { ok: false; error: string; code: "MISSING_FILE" | "FORBIDDEN_FILE" | "SIZE_EXCEEDED" }> {
	const hasher = crypto.createHash("sha256");
	const root = path.resolve(pluginDir);

	const hashFile = async (relPath: string, maxBytes: number): Promise<{ ok: true; size: number } | { ok: false; error: string; code: "MISSING_FILE" | "FORBIDDEN_FILE" | "SIZE_EXCEEDED" }> => {
		const full = path.resolve(root, relPath);
		if (!full.startsWith(`${root}${path.sep}`)) {
			return { ok: false, error: `Path escapes plugin directory: ${relPath}`, code: "FORBIDDEN_FILE" };
		}
		try {
			const stat = await fs.lstat(full);
			if (stat.isSymbolicLink() || !stat.isFile()) {
				return { ok: false, error: `Expected regular file (symlinks disallowed): ${relPath}`, code: "FORBIDDEN_FILE" };
			}
			if (stat.size > maxBytes) {
				return { ok: false, error: `File "${relPath}" exceeds size limit (${maxBytes} bytes).`, code: "SIZE_EXCEEDED" };
			}
			const data = await fs.readFile(full);
			hasher.update(`${relPath}\0${data.byteLength}\0`);
			hasher.update(data);
			return { ok: true, size: data.byteLength };
		} catch {
			return { ok: false, error: `Expected plugin file is missing: ${relPath}`, code: "MISSING_FILE" };
		}
	};

	let totalBytes = 0;

	const manifestRes = await hashFile("manifest.json", PLUGIN_LIMITS.MAX_MANIFEST_BYTES);
	if (!manifestRes.ok) return manifestRes;
	totalBytes += manifestRes.size;

	const entryRes = await hashFile(manifest.entry, PLUGIN_LIMITS.MAX_ENTRY_BYTES);
	if (!entryRes.ok) return entryRes;
	totalBytes += entryRes.size;

	let assetsBytes = 0;
	const sortedAssets = [...manifest.assets].sort();
	for (const assetName of sortedAssets) {
		const assetRes = await hashFile(path.join("assets", assetName), PLUGIN_LIMITS.MAX_ASSETS_TOTAL_BYTES);
		if (!assetRes.ok) return assetRes;
		assetsBytes += assetRes.size;
		totalBytes += assetRes.size;
	}

	if (assetsBytes > PLUGIN_LIMITS.MAX_ASSETS_TOTAL_BYTES) {
		return { ok: false, error: "Combined plugin assets exceed 1.5 MB limit.", code: "SIZE_EXCEEDED" };
	}
	if (totalBytes > PLUGIN_LIMITS.MAX_PACKAGE_BYTES) {
		return { ok: false, error: "Total plugin package exceeds 2 MB limit.", code: "SIZE_EXCEEDED" };
	}

	return { ok: true, hash: hasher.digest("hex") };
}

/**
 * Verifies every expected file of a plugin directory on disk before loading or activating:
 * 1. Rejects unexpected root files or symlinks.
 * 2. Parses and validates `manifest.json`.
 * 3. Verifies entry file (`index.js` or `index.ts`) and all declared `assets/*` exist and fit limits.
 * 4. Verifies deterministic SHA-256 content hash matches `expectedHash` when provided.
 * 5. Ensures runnable JS exists (`.compiled.js` for TypeScript plugins).
 */
export async function verifyPluginFilesOnDisk({
	pluginDir,
	expectedHash,
	writeCompiledIfMissing = false,
}: {
	pluginDir: string;
	expectedHash?: string;
	writeCompiledIfMissing?: boolean;
}): Promise<DiskVerifyResult> {
	const root = path.resolve(pluginDir);

	let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
	try {
		entries = await fs.readdir(root, { withFileTypes: true });
	} catch {
		return { ok: false, error: "Plugin folder does not exist on disk.", code: "MISSING_FILE" };
	}

	for (const entry of entries) {
		if (entry.isSymbolicLink()) {
			return { ok: false, error: `Symlink is not allowed in plugin folder: ${entry.name}`, code: "FORBIDDEN_FILE" };
		}
		if (entry.isDirectory()) {
			if (entry.name !== "assets") {
				return { ok: false, error: `Unexpected folder in plugin package: ${entry.name}`, code: "FORBIDDEN_FILE" };
			}
			continue;
		}
		if (!ALLOWED_ROOT_FILES.has(entry.name)) {
			return { ok: false, error: `Unexpected file in plugin package: ${entry.name}`, code: "FORBIDDEN_FILE" };
		}
	}

	const manifestPath = path.join(root, "manifest.json");
	let rawManifestText: string;
	try {
		const stat = await fs.lstat(manifestPath);
		if (stat.isSymbolicLink() || !stat.isFile()) {
			return { ok: false, error: "manifest.json must be a regular file.", code: "FORBIDDEN_FILE" };
		}
		if (stat.size > PLUGIN_LIMITS.MAX_MANIFEST_BYTES) {
			return { ok: false, error: "manifest.json exceeds 32 KB limit.", code: "SIZE_EXCEEDED" };
		}
		rawManifestText = await fs.readFile(manifestPath, "utf8");
	} catch {
		return { ok: false, error: "Expected file manifest.json is missing.", code: "MISSING_FILE" };
	}

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawManifestText);
	} catch {
		return { ok: false, error: "manifest.json contains invalid JSON.", code: "INVALID_MANIFEST" };
	}

	const manifestResult = parsePluginManifest(parsedJson);
	if (!manifestResult.ok) {
		return {
			ok: false,
			error: `Invalid manifest.json: ${manifestResult.errors.join("; ")}`,
			code: "INVALID_MANIFEST",
		};
	}
	const { manifest } = manifestResult;

	const hashResult = await computePluginContentHash({ pluginDir: root, manifest });
	if (!hashResult.ok) {
		return { ok: false, error: hashResult.error, code: hashResult.code };
	}

	if (expectedHash && hashResult.hash !== expectedHash) {
		return {
			ok: false,
			error: "Plugin files on disk do not match the verified SHA-256 content hash.",
			code: "HASH_MISMATCH",
		};
	}

	const entryPath = path.join(root, manifest.entry);
	const entrySource = await fs.readFile(entryPath, "utf8");

	let compiledJsPath = entryPath;
	let compiledJsSource = entrySource;

	if (manifest.entry === "index.ts") {
		compiledJsPath = path.join(root, ".compiled.js");
		let needsTranspile = true;
		try {
			const stat = await fs.lstat(compiledJsPath);
			if (stat.isFile() && !stat.isSymbolicLink()) {
				compiledJsSource = await fs.readFile(compiledJsPath, "utf8");
				needsTranspile = false;
			}
		} catch {
			needsTranspile = true;
		}

		if (needsTranspile) {
			const transpiled = transpilePluginTypeScript({ source: entrySource, fileName: manifest.entry });
			if (!transpiled.ok) {
				return { ok: false, error: transpiled.error, code: "TRANSPILE_FAILED" };
			}
			compiledJsSource = transpiled.js;
			if (writeCompiledIfMissing) {
				await fs.writeFile(compiledJsPath, compiledJsSource, "utf8");
			}
		}
	}

	return {
		ok: true,
		manifest,
		entrySource,
		compiledJsPath,
		compiledJsSource,
		contentHash: hashResult.hash,
	};
}
