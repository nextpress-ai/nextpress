import { z } from "zod";
import type { PluginSettingsField, PluginSettingsSchemaMap } from "./types";

const REDACTED_SECRET_MASK = "••••••••";

function buildFieldValidator(field: PluginSettingsField): z.ZodTypeAny {
	switch (field.type) {
		case "string": {
			let schema = z.string();
			if (field.min !== undefined) schema = schema.min(field.min);
			if (field.max !== undefined) schema = schema.max(field.max);
			let finalSchema: z.ZodTypeAny = schema;
			if (field.pattern !== undefined) {
				try {
					finalSchema = schema.regex(new RegExp(field.pattern));
				} catch {
					// Invalid regex patterns from untrusted manifests fail closed.
					finalSchema = schema.refine(() => false, { message: "Invalid setting validation pattern." });
				}
			}
			if (field.default !== undefined) return finalSchema.default(field.default);
			return field.required ? finalSchema : finalSchema.optional();
		}

		case "number": {
			let schema = z.number().finite();
			if (field.integer) schema = schema.int();
			if (field.min !== undefined) schema = schema.min(field.min);
			if (field.max !== undefined) schema = schema.max(field.max);
			if (field.default !== undefined) return schema.default(field.default);
			return field.required ? schema : schema.optional();
		}

		case "boolean": {
			const schema = z.boolean();
			if (field.default !== undefined) return schema.default(field.default);
			return field.required ? schema : schema.optional();
		}

		case "enum": {
			const schema = z.enum(field.options);
			if (field.default !== undefined && field.options.includes(field.default)) {
				return schema.default(field.default);
			}
			return field.required ? schema : schema.optional();
		}

		case "url": {
			const schema = z
				.string()
				.trim()
				.url("Must be a valid URL.")
				.refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
					message: "URL must start with http:// or https://.",
				});
			if (field.default !== undefined) return schema.default(field.default);
			return field.required ? schema : schema.optional();
		}

		case "secret": {
			let schema = z.string();
			if (field.min !== undefined) schema = schema.min(field.min);
			if (field.max !== undefined) schema = schema.max(field.max);
			return field.required ? schema : schema.optional();
		}
	}
}

/**
 * Compiles a plugin manifest's declarative JSON settings map into a strict Zod object schema.
 * Runs entirely on static JSON so untrusted plugin code never executes just to validate or render settings.
 */
export function compilePluginSettingsSchema(
	settingsMap: PluginSettingsSchemaMap,
): z.ZodObject<Record<string, z.ZodTypeAny>> {
	const shape: Record<string, z.ZodTypeAny> = {};
	for (const [key, field] of Object.entries(settingsMap)) {
		shape[key] = buildFieldValidator(field);
	}
	return z.object(shape).strip();
}

export type ValidateSettingsResult =
	| { ok: true; values: Record<string, unknown> }
	| { ok: false; errors: string[] };

/** Validates and applies manifest defaults to a plugin's site settings object. */
export function validatePluginSettings({
	schemaMap,
	values,
}: {
	schemaMap: PluginSettingsSchemaMap;
	values: Record<string, unknown>;
}): ValidateSettingsResult {
	const validator = compilePluginSettingsSchema(schemaMap);
	const parsed = validator.safeParse(values);
	if (!parsed.success) {
		const errors = parsed.error.issues.map((issue) => {
			const key = issue.path.join(".");
			return key ? `${key}: ${issue.message}` : issue.message;
		});
		return { ok: false, errors };
	}
	return { ok: true, values: parsed.data };
}

/**
 * Masks `secret` fields before returning settings to the admin UI or writing logs.
 * Keeps existing secret values intact when an admin saves other fields without retyping the secret.
 */
export function redactPluginSettings({
	schemaMap,
	values,
}: {
	schemaMap: PluginSettingsSchemaMap;
	values: Record<string, unknown>;
}): Record<string, unknown> {
	const output: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(schemaMap)) {
		const raw = values[key];
		if (field.type === "secret") {
			output[key] = typeof raw === "string" && raw.length > 0 ? REDACTED_SECRET_MASK : "";
		} else if (raw !== undefined) {
			output[key] = raw;
		} else if ("default" in field && field.default !== undefined) {
			output[key] = field.default;
		}
	}
	return output;
}

/** Merges incoming admin settings updates while preserving untouched masked secret values. */
export function mergePluginSettingsPreservingSecrets({
	schemaMap,
	existing,
	incoming,
}: {
	schemaMap: PluginSettingsSchemaMap;
	existing: Record<string, unknown>;
	incoming: Record<string, unknown>;
}): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...incoming };
	for (const [key, field] of Object.entries(schemaMap)) {
		if (field.type !== "secret") continue;
		const nextVal = incoming[key];
		if (nextVal === REDACTED_SECRET_MASK || nextVal === undefined) {
			if (existing[key] !== undefined) {
				merged[key] = existing[key];
			}
		}
	}
	return merged;
}

/** Returns secret values present in settings so host log formatters can scrub them. */
export function collectPluginSecretValues({
	schemaMap,
	values,
}: {
	schemaMap: PluginSettingsSchemaMap;
	values: Record<string, unknown>;
}): string[] {
	const secrets: string[] = [];
	for (const [key, field] of Object.entries(schemaMap)) {
		if (field.type !== "secret") continue;
		const val = values[key];
		if (typeof val === "string" && val.length >= 4) {
			secrets.push(val);
		}
	}
	return secrets;
}
