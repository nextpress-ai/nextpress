import ts from "typescript";
import type {
	PluginManifest,
	PluginResourceScope,
	PluginScanFinding,
	PluginScanReport,
} from "./types";

const FORBIDDEN_IDENTIFIERS = new Set([
	"eval",
	"Function",
	"AsyncFunction",
	"GeneratorFunction",
	"process",
	"Bun",
	"Deno",
	"globalThis",
	"global",
	"require",
	"__dirname",
	"__filename",
	"module",
]);

const FORBIDDEN_MODULE_STRINGS = new Set([
	"fs",
	"node:fs",
	"fs/promises",
	"node:fs/promises",
	"child_process",
	"node:child_process",
	"worker_threads",
	"node:worker_threads",
	"cluster",
	"node:cluster",
	"vm",
	"node:vm",
	"os",
	"node:os",
	"net",
	"node:net",
	"dns",
	"node:dns",
	"http",
	"node:http",
	"https",
	"node:https",
	"process",
	"node:process",
]);

const RAW_NETWORK_IDENTIFIERS = new Set(["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]);

const RESOURCE_WRITE_METHODS = new Set(["create", "update", "delete", "remove", "set", "publish", "unpublish"]);

const RESOURCE_DOMAINS: Record<string, PluginResourceScope> = {
	posts: "posts:write",
	pages: "pages:write",
	blogs: "blogs:write",
	comments: "comments:write",
	media: "media:write",
	templates: "templates:write",
	options: "settings:write",
	settings: "settings:write",
};

const MAX_ENCODED_STRING_LENGTH = 4096;
const HIGH_ENTROPY_BASE64_REGEX = /^[A-Za-z0-9+/=]{512,}$/;
const CONTROL_CHAR_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const UNICODE_ESCAPE_REGEX = /\\u\{?[0-9a-fA-F]{4,6}\}?/g;

function nodePosition(sourceFile: ts.SourceFile, node: ts.Node): { line: number; column: number } {
	const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
	return { line: pos.line + 1, column: pos.character + 1 };
}

/** Evaluates simple string concatenations like `"proc" + "ess"` to catch split-string evasions. */
function evalStaticString(node: ts.Expression): string | null {
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
		return node.text;
	}
	if (ts.isParenthesizedExpression(node)) {
		return evalStaticString(node.expression);
	}
	if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		const left = evalStaticString(node.left);
		const right = evalStaticString(node.right);
		if (left !== null && right !== null) return left + right;
	}
	return null;
}

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
	if (!node.importClause) return false;
	if (node.importClause.isTypeOnly) return true;
	const bindings = node.importClause.namedBindings;
	if (bindings && ts.isNamedImports(bindings) && !node.importClause.name) {
		return bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly);
	}
	return false;
}

function isPropertyAccessOnObject(node: ts.Node): boolean {
	return ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
}

function isPropertyDeclarationKey(node: ts.Node): boolean {
	return (
		(ts.isPropertyAssignment(node.parent) && node.parent.name === node) ||
		(ts.isMethodDeclaration(node.parent) && node.parent.name === node) ||
		(ts.isPropertySignature(node.parent) && node.parent.name === node)
	);
}

/**
 * Parses a single-file plugin entry using the TypeScript AST and flags forbidden APIs,
 * dynamic evaluation, runtime imports, obfuscation signals, and manifest capability mismatches.
 */
export function scanPluginSource({
	source,
	fileName = "index.ts",
	manifest,
}: {
	source: string;
	fileName?: string;
	manifest: PluginManifest;
}): PluginScanReport {
	const blocks: PluginScanFinding[] = [];
	const warnings: PluginScanFinding[] = [];
	const detectedAssets = new Set<string>();
	const detectedWriteScopes = new Set<PluginResourceScope>();
	const declaredResources = new Set<string>(manifest.capabilities.resources.map((item) => item.scope));
	const declaredAssets = new Set<string>(manifest.assets);

	if (CONTROL_CHAR_REGEX.test(source)) {
		blocks.push({
			code: "CONTROL_CHARACTERS",
			severity: "block",
			message: "Plugin source contains non-printable control characters.",
		});
	}

	const unicodeEscapes = source.match(UNICODE_ESCAPE_REGEX);
	if (unicodeEscapes && unicodeEscapes.length > 20) {
		blocks.push({
			code: "EXCESSIVE_UNICODE_ESCAPES",
			severity: "block",
			message: "Plugin source contains excessive unicode escape sequences typical of obfuscation.",
		});
	}

	const scriptKind = fileName.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
	const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, scriptKind);

	let hasDefaultExportFunction = false;
	let hasContextGuard = false;

	const addBlock = (code: string, message: string, node: ts.Node) => {
		const pos = nodePosition(sourceFile, node);
		blocks.push({ code, severity: "block", message, ...pos });
	};

	const addWarn = (code: string, message: string, node: ts.Node) => {
		const pos = nodePosition(sourceFile, node);
		warnings.push({ code, severity: "warn", message, ...pos });
	};

	const visit = (node: ts.Node): void => {
		// 1. Block runtime imports and re-exports (type-only imports are allowed).
		if (ts.isImportDeclaration(node)) {
			if (!isTypeOnlyImport(node)) {
				addBlock("RUNTIME_IMPORT", "Plugins must be self-contained single files with no runtime imports.", node);
			}
			return;
		}
		if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
			addBlock("RUNTIME_REEXPORT", "Plugins cannot re-export from external files or modules.", node);
			return;
		}

		// 2. Detect default export factory function.
		if (ts.isFunctionDeclaration(node)) {
			const hasExport = node.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword);
			const hasDefault = node.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.DefaultKeyword);
			if (hasExport && hasDefault) {
				hasDefaultExportFunction = true;
			}
		} else if (ts.isExportAssignment(node) && !node.isExportEquals) {
			if (ts.isFunctionExpression(node.expression) || ts.isArrowFunction(node.expression) || ts.isIdentifier(node.expression)) {
				hasDefaultExportFunction = true;
			}
		}

		// 3. Detect `if (!nextpress)` style guard.
		if (ts.isIfStatement(node) && ts.isPrefixUnaryExpression(node.expression)) {
			if (node.expression.operator === ts.SyntaxKind.ExclamationToken) {
				hasContextGuard = true;
			}
		}

		// 4. Block dynamic import(...) calls and direct eval / Function / require calls.
		if (ts.isCallExpression(node)) {
			if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
				addBlock("DYNAMIC_IMPORT", "Dynamic import() is not allowed in plugins.", node);
			}

			// Detect `nextpress.use({ asset: "..." })`
			if (
				ts.isPropertyAccessExpression(node.expression) &&
				node.expression.name.text === "use" &&
				node.arguments.length >= 1 &&
				ts.isObjectLiteralExpression(node.arguments[0])
			) {
				for (const prop of node.arguments[0].properties) {
					if (
						ts.isPropertyAssignment(prop) &&
						ts.isIdentifier(prop.name) &&
						prop.name.text === "asset"
					) {
						const assetName = evalStaticString(prop.initializer);
						if (assetName !== null) {
							detectedAssets.add(assetName);
							if (!declaredAssets.has(assetName)) {
								addWarn(
									"UNDECLARED_ASSET",
									`Plugin references asset "${assetName}" which is not listed in manifest.assets.`,
									prop,
								);
							}
						}
					}
				}
			}

			// Detect `nextpress.resources.<domain>.<method>(...)` write calls
			if (ts.isPropertyAccessExpression(node.expression)) {
				const methodName = node.expression.name.text;
				const target = node.expression.expression;
				if (ts.isPropertyAccessExpression(target)) {
					const domain = target.name.text;
					const parentObj = target.expression;
					if (
						ts.isPropertyAccessExpression(parentObj) &&
						parentObj.name.text === "resources" &&
						RESOURCE_WRITE_METHODS.has(methodName)
					) {
						const requiredScope = RESOURCE_DOMAINS[domain];
						if (requiredScope) {
							detectedWriteScopes.add(requiredScope);
							if (!declaredResources.has(requiredScope)) {
								addWarn(
									"UNDECLARED_WRITE_SCOPE",
									`Plugin calls resources.${domain}.${methodName} without declaring "${requiredScope}" in manifest.json.`,
									node,
								);
							}
						}
					}
				}
			}
		}

		// 5. Block `new Function(...)` or `new Proxy(globalThis, ...)`
		if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
			if (FORBIDDEN_IDENTIFIERS.has(node.expression.text)) {
				addBlock("FORBIDDEN_CONSTRUCTOR", `Constructing "${node.expression.text}" is not allowed in plugins.`, node);
			}
		}

		// 6. Block `.constructor.constructor` prototype-chain escape.
		if (
			ts.isPropertyAccessExpression(node) &&
			node.name.text === "constructor" &&
			ts.isPropertyAccessExpression(node.expression) &&
			node.expression.name.text === "constructor"
		) {
			addBlock("CONSTRUCTOR_ESCAPE", "Accessing constructor.constructor is not allowed in plugins.", node);
		}

		// 7. Block bracket lookups assembling forbidden identifiers (`obj["proc" + "ess"]` or `obj["constructor"]`).
		if (ts.isElementAccessExpression(node) && node.argumentExpression) {
			const resolved = evalStaticString(node.argumentExpression);
			if (resolved !== null) {
				if (FORBIDDEN_IDENTIFIERS.has(resolved) || resolved === "constructor" || resolved === "__proto__") {
					addBlock("COMPUTED_ESCAPE", `Computed property access to "${resolved}" is not allowed in plugins.`, node);
				}
			}
		}

		// 8. Block direct references to forbidden runtime identifiers.
		if (ts.isIdentifier(node) && !isPropertyAccessOnObject(node) && !isPropertyDeclarationKey(node)) {
			const name = node.text;
			if (FORBIDDEN_IDENTIFIERS.has(name)) {
				addBlock("FORBIDDEN_IDENTIFIER", `Direct access to "${name}" is not allowed in plugins.`, node);
			} else if (RAW_NETWORK_IDENTIFIERS.has(name)) {
				if (!manifest.capabilities.network.enabled) {
					addWarn(
						"UNDECLARED_NETWORK_API",
						`Plugin references "${name}" while network capability is disabled; use nextpress.fetch with an approved domain allowlist.`,
						node,
					);
				} else {
					addWarn(
						"RAW_NETWORK_API",
						`Plugin references global "${name}" directly; use nextpress.fetch so domain allowlists are enforced.`,
						node,
					);
				}
			}
		}

		// 9. Flag forbidden Node module string literals (e.g. `"node:fs"`, `"child_process"`) and huge encoded blobs.
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
			if (FORBIDDEN_MODULE_STRINGS.has(node.text)) {
				addBlock("FORBIDDEN_MODULE_REF", `Reference to host module "${node.text}" is not allowed.`, node);
			} else if (node.text.length >= MAX_ENCODED_STRING_LENGTH && HIGH_ENTROPY_BASE64_REGEX.test(node.text)) {
				addBlock("OBFUSCATED_PAYLOAD", "Large encoded string payload detected; store static data in assets/ instead.", node);
			}
		}

		ts.forEachChild(node, visit);
	};

	visit(sourceFile);

	if (!hasDefaultExportFunction) {
		blocks.push({
			code: "MISSING_DEFAULT_EXPORT",
			severity: "block",
			message: "Plugin entry must export a default factory function: export default function createPlugin(nextpress).",
		});
	}

	if (!hasContextGuard) {
		warnings.push({
			code: "MISSING_CONTEXT_GUARD",
			severity: "warn",
			message: "Add an `if (!nextpress)` guard at the top of createPlugin so missing context fails clearly.",
		});
	}

	return {
		passed: blocks.length === 0,
		scannedAt: new Date().toISOString(),
		blocks,
		warnings,
		detectedAssets: [...detectedAssets],
		detectedWriteScopes: [...detectedWriteScopes],
	};
}
