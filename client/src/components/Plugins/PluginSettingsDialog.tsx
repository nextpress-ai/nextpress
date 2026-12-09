import { useState, type JSX } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { SlidersHorizontal } from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { apiRequest } from "@/lib/queryClient";
import { resolvePluginError, showErrorToast, showSuccessToast } from "@/lib/sonner-toast";
import type { PluginManifest, PluginSettingsField } from "@shared/plugins";
import type { InstalledPluginItem } from "./types";

type PluginSettingsDialogProps = {
	plugin: InstalledPluginItem | null;
	siteId: string | null;
	onClose: () => void;
};

function initialFormState(
	schemaMap: Record<string, PluginSettingsField>,
	saved: Record<string, unknown>,
): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(schemaMap)) {
		if (saved[key] !== undefined) {
			result[key] = saved[key];
		} else if ("default" in field && field.default !== undefined) {
			result[key] = field.default;
		} else if (field.type === "boolean") {
			result[key] = false;
		} else {
			result[key] = "";
		}
	}
	return result;
}

function PluginSettingsForm({
	plugin,
	siteId,
	onClose,
}: {
	plugin: InstalledPluginItem;
	siteId: string;
	onClose: () => void;
}): JSX.Element {
	const queryClient = useQueryClient();
	const manifest = plugin.manifest as PluginManifest | undefined;
	const schemaMap = manifest?.settings ?? {};
	const entries = Object.entries(schemaMap);

	const [values, setValues] = useState<Record<string, unknown>>(() =>
		initialFormState(schemaMap, plugin.siteSettings ?? {}),
	);

	const saveMutation = useMutation({
		mutationFn: async () => {
			const coerced: Record<string, unknown> = {};
			for (const [key, field] of entries) {
				const raw = values[key];
				if (field.type === "number") {
					const num = typeof raw === "number" ? raw : Number(raw);
					if (!Number.isNaN(num)) coerced[key] = num;
				} else if (field.type === "boolean") {
					coerced[key] = Boolean(raw);
				} else if (typeof raw === "string") {
					if (raw.length > 0 || field.required) {
						coerced[key] = raw;
					}
				}
			}

			const response = await apiRequest("PUT", `/api/plugins/${plugin.id}/settings`, {
				siteId,
				settings: coerced,
			});
			return response.json();
		},
		onSuccess: () => {
			showSuccessToast(`Saved settings for ${plugin.name}.`);
			queryClient.invalidateQueries({ queryKey: ["/api/plugins"] });
			onClose();
		},
		onError: (error: unknown) => {
			showErrorToast(resolvePluginError(error));
		},
	});

	return (
		<DialogContent className="max-w-lg" showCloseButton={!saveMutation.isPending}>
			<form
				className="contents"
				onSubmit={(event) => {
					event.preventDefault();
					saveMutation.mutate();
				}}
			>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2 text-xl">
						<SlidersHorizontal className="h-5 w-5" />
						{plugin.name} settings
					</DialogTitle>
					<DialogDescription>
						Settings apply to the currently selected site and are validated against the plugin manifest.
					</DialogDescription>
				</DialogHeader>

				<div className="max-h-[65vh] space-y-4 overflow-y-auto py-2">
					{entries.length === 0 ? (
						<p className="text-sm text-npb-text-muted">This plugin has no configurable settings.</p>
					) : (
						entries.map(([key, field]) => {
							const id = `plugin-setting-${key}`;
							const value = values[key];

							if (field.type === "boolean") {
								return (
									<div key={key} className="flex items-center justify-between gap-4 rounded-md border border-npb-divider px-3 py-2.5">
										<div className="space-y-0.5">
											<Label htmlFor={id}>{field.label}</Label>
											{field.description ? (
												<p className="text-xs text-npb-text-muted">{field.description}</p>
											) : null}
										</div>
										<Switch
											id={id}
											checked={Boolean(value)}
											disabled={saveMutation.isPending}
											onCheckedChange={(checked) => setValues((prev) => ({ ...prev, [key]: checked }))}
										/>
									</div>
								);
							}

							if (field.type === "enum") {
								return (
									<div key={key} className="space-y-1.5">
										<Label htmlFor={id}>{field.label}</Label>
										<Select
											value={typeof value === "string" ? value : field.options[0]}
											disabled={saveMutation.isPending}
											onValueChange={(next) => setValues((prev) => ({ ...prev, [key]: next }))}
										>
											<SelectTrigger id={id}>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{field.options.map((option) => (
													<SelectItem key={option} value={option}>
														{option}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										{field.description ? (
											<p className="text-xs text-npb-text-muted">{field.description}</p>
										) : null}
									</div>
								);
							}

							return (
								<div key={key} className="space-y-1.5">
									<Label htmlFor={id}>
										{field.label}
										{field.required ? <span className="ml-1 text-red-500">*</span> : null}
									</Label>
									<Input
										id={id}
										type={
											field.type === "number"
												? "number"
												: field.type === "secret"
													? "password"
													: field.type === "url"
														? "url"
														: "text"
										}
										value={value === undefined || value === null ? "" : String(value)}
										min={field.type === "number" ? field.min : undefined}
										max={field.type === "number" ? field.max : undefined}
										disabled={saveMutation.isPending}
										onChange={(event) => setValues((prev) => ({ ...prev, [key]: event.target.value }))}
									/>
									{field.description ? (
										<p className="text-xs text-npb-text-muted">{field.description}</p>
									) : null}
								</div>
							);
						})
					)}
				</div>

				<DialogFooter>
					<Button type="button" variant="outline" onClick={onClose} disabled={saveMutation.isPending}>
						Cancel
					</Button>
					<Button type="submit" className="npb-btn-accent" disabled={saveMutation.isPending || entries.length === 0}>
						{saveMutation.isPending ? "Saving..." : "Save settings"}
					</Button>
				</DialogFooter>
			</form>
		</DialogContent>
	);
}

/** Auto-rendered per-site settings dialog compiled from `manifest.json` field definitions. */
export function PluginSettingsDialog({
	plugin,
	siteId,
	onClose,
}: PluginSettingsDialogProps): JSX.Element {
	const open = Boolean(plugin && siteId);
	return (
		<Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
			{plugin && siteId ? (
				<PluginSettingsForm key={`${plugin.id}-${siteId}`} plugin={plugin} siteId={siteId} onClose={onClose} />
			) : null}
		</Dialog>
	);
}
