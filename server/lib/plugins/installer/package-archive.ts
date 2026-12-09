import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { PLUGIN_LIMITS } from "@shared/plugins";

const gunzip = promisify(zlib.gunzip);
const gzip = promisify(zlib.gzip);

const ALLOWED_ROOT_NAMES = new Set(["manifest.json", "index.js", "index.ts", "README.md", "LICENSE"]);
const ALLOWED_ASSET_EXTS = new Set([".txt", ".md", ".json", ".html", ".css", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif"]);

export type ArchiveFileEntry = {
	relativePath: string;
	content: Buffer;
};

function readTarString(buf: Buffer, start: number, length: number): string {
	const slice = buf.subarray(start, start + length);
	const zeroIndex = slice.indexOf(0);
	const clean = zeroIndex === -1 ? slice : slice.subarray(0, zeroIndex);
	return clean.toString("utf8").trim();
}

function readTarOctal(buf: Buffer, start: number, length: number): number {
	const raw = readTarString(buf, start, length).replace(/[^0-7]/g, "");
	return raw.length > 0 ? Number.parseInt(raw, 8) : 0;
}

function normalizeArchiveRelPath(rawPath: string, stripLeadingFolder: boolean): string | null {
	let normalized = rawPath.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
	if (stripLeadingFolder) {
		const slashIdx = normalized.indexOf("/");
		if (slashIdx === -1) return null;
		normalized = normalized.slice(slashIdx + 1);
	}
	if (!normalized || normalized.endsWith("/")) return null;
	if (normalized.includes("..") || normalized.includes("\0")) return null;
	const parts = normalized.split("/");
	if (parts.some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))) {
		return null;
	}
	return normalized;
}

function isAllowedPluginArchivePath(relPath: string): boolean {
	if (!relPath.includes("/")) {
		return ALLOWED_ROOT_NAMES.has(relPath);
	}
	if (relPath.startsWith("assets/")) {
		const ext = path.extname(relPath).toLowerCase();
		return ALLOWED_ASSET_EXTS.has(ext);
	}
	return false;
}

/**
 * Safely unpacks a `.tar.gz` plugin archive (from Nextpress Cloud or GitHub tarball API).
 * Enforces strict path allowlisting, blocks symlinks and path traversal, and caps unpacked bytes at 2 MB.
 */
export async function extractAllowlistedTarGz({
	archiveBytes,
	stripLeadingFolder = false,
}: {
	archiveBytes: Buffer;
	stripLeadingFolder?: boolean;
}): Promise<{ ok: true; files: ArchiveFileEntry[] } | { ok: false; error: string }> {
	if (archiveBytes.byteLength > PLUGIN_LIMITS.MAX_PACKAGE_BYTES * 2) {
		return { ok: false, error: "Plugin archive exceeds maximum compressed size limit." };
	}

	let tarBuf: Buffer;
	try {
		tarBuf = await gunzip(archiveBytes, { maxOutputLength: PLUGIN_LIMITS.MAX_PACKAGE_BYTES * 4 });
	} catch {
		return { ok: false, error: "Could not decompress plugin archive. Ensure it is a valid .tar.gz package." };
	}

	const files: ArchiveFileEntry[] = [];
	let totalBytes = 0;
	let assetCount = 0;
	let offset = 0;
	let paxPathOverride: string | null = null;

	while (offset + 512 <= tarBuf.length) {
		const header = tarBuf.subarray(offset, offset + 512);
		const isZeroBlock = header.every((byte) => byte === 0);
		if (isZeroBlock) break;

		const rawName = readTarString(header, 0, 100);
		const prefix = readTarString(header, 345, 155);
		const typeFlag = String.fromCharCode(header[156] || 48);
		const size = readTarOctal(header, 124, 12);
		const fullRawName = paxPathOverride ?? (prefix ? `${prefix}/${rawName}` : rawName);
		paxPathOverride = null;

		const dataStart = offset + 512;
		const dataEnd = dataStart + size;
		const nextOffset = dataStart + Math.ceil(size / 512) * 512;

		if (dataEnd > tarBuf.length) {
			return { ok: false, error: "Corrupted plugin archive: entry extends past end of file." };
		}

		// PAX extended header (`x`) or GNU longname (`L`)
		if (typeFlag === "L") {
			paxPathOverride = tarBuf.subarray(dataStart, dataEnd).toString("utf8").replace(/\0+$/, "");
			offset = nextOffset;
			continue;
		}
		if (typeFlag === "x") {
			const paxText = tarBuf.subarray(dataStart, dataEnd).toString("utf8");
			const match = /\d+ path=([^\n]+)\n/.exec(paxText);
			if (match?.[1]) paxPathOverride = match[1];
			offset = nextOffset;
			continue;
		}
		if (typeFlag === "g" || typeFlag === "5") {
			offset = nextOffset;
			continue;
		}
		// Reject symlinks (`2`) and hardlinks (`1`) inside plugin archives.
		if (typeFlag === "1" || typeFlag === "2") {
			return { ok: false, error: `Plugin archive contains disallowed link entry: ${fullRawName}` };
		}

		// Regular file (`0` or `\0`)
		if (typeFlag === "0" || typeFlag === "\0") {
			const relPath = normalizeArchiveRelPath(fullRawName, stripLeadingFolder);
			if (relPath && isAllowedPluginArchivePath(relPath)) {
				if (relPath.startsWith("assets/")) {
					assetCount += 1;
					if (assetCount > PLUGIN_LIMITS.MAX_ASSET_FILES) {
						return { ok: false, error: `Plugin exceeds maximum ${PLUGIN_LIMITS.MAX_ASSET_FILES} asset files.` };
					}
				}
				totalBytes += size;
				if (totalBytes > PLUGIN_LIMITS.MAX_PACKAGE_BYTES) {
					return { ok: false, error: "Unpacked plugin files exceed the 2 MB size limit." };
				}
				files.push({
					relativePath: relPath,
					content: Buffer.from(tarBuf.subarray(dataStart, dataEnd)),
				});
			}
		}

		offset = nextOffset;
	}

	if (files.length === 0) {
		return { ok: false, error: "Archive does not contain a valid Nextpress plugin (missing manifest.json and entry file)." };
	}

	return { ok: true, files };
}

/** Writes extracted allowlisted archive files into a clean target directory. */
export async function writeExtractedFilesToDir({
	targetDir,
	files,
}: {
	targetDir: string;
	files: readonly ArchiveFileEntry[];
}): Promise<void> {
	const root = path.resolve(targetDir);
	await fs.mkdir(root, { recursive: true });
	for (const entry of files) {
		const dest = path.resolve(root, entry.relativePath);
		if (!dest.startsWith(`${root}${path.sep}`)) {
			throw new Error(`Refusing to write outside target directory: ${entry.relativePath}`);
		}
		await fs.mkdir(path.dirname(dest), { recursive: true });
		await fs.writeFile(dest, entry.content);
	}
}

function writeTarHeader({ name, size }: { name: string; size: number }): Buffer {
	const header = Buffer.alloc(512, 0);
	const nameBytes = Buffer.from(name, "utf8");
	if (nameBytes.length > 100) {
		throw new Error(`Archive path exceeds 100 bytes: ${name}`);
	}
	nameBytes.copy(header, 0);
	Buffer.from("0000644\0", "ascii").copy(header, 100);
	Buffer.from("0000000\0", "ascii").copy(header, 108);
	Buffer.from("0000000\0", "ascii").copy(header, 116);
	Buffer.from(`${size.toString(8).padStart(11, "0")}\0`, "ascii").copy(header, 124);
	Buffer.from(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, "0")}\0`, "ascii").copy(header, 136);
	header.fill(0x20, 148, 156);
	header[156] = 48; // '0' regular file
	Buffer.from("ustar\0", "ascii").copy(header, 257);
	Buffer.from("00", "ascii").copy(header, 263);

	let checksum = 0;
	for (let i = 0; i < 512; i += 1) {
		checksum += header[i];
	}
	Buffer.from(`${checksum.toString(8).padStart(6, "0")}\0 `, "ascii").copy(header, 148);
	return header;
}

/** Packs allowlisted plugin files into a deterministic `.tar.gz` buffer (used by Cloud and tests). */
export async function packPluginTarGz(files: readonly ArchiveFileEntry[]): Promise<Buffer> {
	const chunks: Buffer[] = [];
	const sorted = [...files].sort((a, b) => a.relativePath.localeCompare(b.relativePath));
	for (const file of sorted) {
		chunks.push(writeTarHeader({ name: file.relativePath, size: file.content.byteLength }));
		chunks.push(file.content);
		const remainder = file.content.byteLength % 512;
		if (remainder > 0) {
			chunks.push(Buffer.alloc(512 - remainder, 0));
		}
	}
	chunks.push(Buffer.alloc(1024, 0));
	return gzip(Buffer.concat(chunks));
}
