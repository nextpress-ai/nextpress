import { useMemo, useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	AlertTriangle,
	GitBranch,
	Plug,
	RefreshCw,
	ShieldCheck,
	SlidersHorizontal,
	Trash2,
} from "lucide-react";
import { AdminLayout } from "@/components/AdminLayout";
import { InstallPluginDialog, securityScoreTone } from "@/components/Plugins/InstallPluginDialog";
import { MarketplaceTab } from "@/components/Plugins/MarketplaceTab";
import { PluginSettingsDialog } from "@/components/Plugins/PluginSettingsDialog";
import type {
	InstalledPluginItem,
	PendingUpdateApproval,
	StagedPluginPreviewPayload,
} from "@/components/Plugins/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { useOptionalActiveSite } from "@/hooks/useActiveSite";
import { apiRequest } from "@/lib/queryClient";
import { resolvePluginError, showErrorToast, showSuccessToast } from "@/lib/sonner-toast";
import { describePluginRunsWhen } from "@shared/plugin-record";
import type { PluginManifest } from "@shared/plugins";

const sortPlugins = (plugins: readonly InstalledPluginItem[]): InstalledPluginItem[] =>
	[...plugins].sort((left, right) => left.name.localeCompare(right.name));

const sourceLabel = (source: string | null | undefined): string => {
	if (source === "marketplace") return "Marketplace";
	if (source === "github_direct") return "GitHub";
	return "Built-in";
};

/**
 * Manages globally installed plugins, per-site activation switches, manifest-compiled settings,
 * Marketplace installs, direct GitHub URL installs, updates with permission diffs, and safe removal.
 */
export default function Plugins(): JSX.Element {
	const queryClient = useQueryClient();
	const siteContext = useOptionalActiveSite();
	const activeSiteId = siteContext?.activeSiteId ?? null;

	const [installOpen, setInstallOpen] = useState(false);
	const [stagedPreview, setStagedPreview] = useState<StagedPluginPreviewPayload | null>(null);
	const [settingsTarget, setSettingsTarget] = useState<InstalledPluginItem | null>(null);
	const [removeTarget, setRemoveTarget] = useState<InstalledPluginItem | null>(null);
	const [pendingApproval, setPendingApproval] = useState<PendingUpdateApproval | null>(null);

	const pluginsEndpoint = activeSiteId
		? `/api/plugins?siteId=${encodeURIComponent(activeSiteId)}`
		: "/api/plugins";

	const { data, isLoading } = useQuery<InstalledPluginItem[]>({
		queryKey: ["/api/plugins", activeSiteId],
		queryFn: async () => {
			const res = await fetch(pluginsEndpoint, { credentials: "include" });
			if (!res.ok) throw new Error("Failed to load plugins");
			return (await res.json()) as InstalledPluginItem[];
		},
	});

	const plugins = useMemo(() => sortPlugins(data ?? []), [data]);
	const installedSlugs = useMemo(
		() => new Set(plugins.map((item) => item.slug).filter((slug): slug is string => Boolean(slug))),
		[plugins],
	);

	const toggleMutation = useMutation({
		mutationFn: async ({ plugin, enable }: { plugin: InstalledPluginItem; enable: boolean }) => {
			const action = enable ? "activate" : "deactivate";
			const res = await apiRequest("POST", `/api/plugins/${plugin.id}/${action}`, {
				siteId: activeSiteId ?? undefined,
			});
			return { plugin, enable, body: await res.json() };
		},
		onSuccess: ({ plugin, enable }) => {
			showSuccessToast(
				enable
					? `${plugin.name} is now active for this site.`
					: `${plugin.name} was turned off for this site.`,
			);
			queryClient.invalidateQueries({ queryKey: ["/api/plugins"] });
		},
		onError: (error: unknown) => {
			showErrorToast(resolvePluginError(error));
		},
	});

	const updateMutation = useMutation({
		mutationFn: async ({
			plugin,
			stagingId,
			approveExpandedCapabilities,
		}: {
			plugin: InstalledPluginItem;
			stagingId?: string;
			approveExpandedCapabilities?: boolean;
		}) => {
			let nextStagingId = stagingId;
			if (!nextStagingId) {
				const previewRes = await apiRequest("POST", `/api/plugins/${plugin.id}/preview-update`, {});
				const preview = (await previewRes.json()) as StagedPluginPreviewPayload;
				nextStagingId = preview.stagingId;
			}
			const res = await apiRequest("POST", `/api/plugins/${plugin.id}/update`, {
				stagingId: nextStagingId,
				approveExpandedCapabilities,
			});
			return {
				plugin,
				stagingId: nextStagingId,
				result: (await res.json()) as
					| { status: "updated" }
					| { status: "needs_approval"; diff: PendingUpdateApproval["diff"]; preview: StagedPluginPreviewPayload },
			};
		},
		onSuccess: ({ plugin, stagingId, result }) => {
			if (result.status === "needs_approval") {
				setPendingApproval({
					pluginId: plugin.id,
					pluginName: plugin.name,
					stagingId,
					diff: result.diff,
					preview: result.preview,
				});
				return;
			}
			setPendingApproval(null);
			showSuccessToast(`${plugin.name} was updated.`);
			queryClient.invalidateQueries({ queryKey: ["/api/plugins"] });
		},
		onError: (error: unknown) => {
			showErrorToast(resolvePluginError(error));
		},
	});

	const removeMutation = useMutation({
		mutationFn: async (plugin: InstalledPluginItem) => {
			await apiRequest("DELETE", `/api/plugins/${plugin.id}`);
			return plugin;
		},
		onSuccess: (plugin) => {
			showSuccessToast(`${plugin.name} was removed.`);
			setRemoveTarget(null);
			queryClient.invalidateQueries({ queryKey: ["/api/plugins"] });
		},
		onError: (error: unknown) => {
			showErrorToast(resolvePluginError(error));
		},
	});

	const anyPending =
		toggleMutation.isPending || updateMutation.isPending || removeMutation.isPending;

	const openDirectInstall = (): void => {
		setStagedPreview(null);
		setInstallOpen(true);
	};

	const openMarketplaceConsent = (preview: StagedPluginPreviewPayload): void => {
		setStagedPreview(preview);
		setInstallOpen(true);
	};

	return (
		<AdminLayout
			title="Plugins"
			actions={
				<Button className="npb-btn-accent" onClick={openDirectInstall}>
					<GitBranch className="mr-2 h-4 w-4" />
					Install from GitHub
				</Button>
			}
		>
			<Card className="admin-surface">
				<CardContent className="pt-4">
					<Tabs defaultValue="installed">
						<TabsList className="mb-4">
							<TabsTrigger value="installed">Installed ({plugins.length})</TabsTrigger>
							<TabsTrigger value="marketplace">Marketplace</TabsTrigger>
						</TabsList>

						<TabsContent value="installed">
							{isLoading ? (
								<div role="status" className="py-12 text-center text-sm text-npb-text-muted">
									Loading plugins...
								</div>
							) : plugins.length === 0 ? (
								<div className="py-12 text-center">
									<Plug className="mx-auto mb-3 h-8 w-8 text-npb-text-muted" aria-hidden />
									<p className="text-npb-text-primary">No plugins installed yet.</p>
									<p className="mt-1 text-sm text-npb-text-muted">
										Install from the Marketplace tab or enter any GitHub repository URL.
									</p>
									<Button className="mt-4 npb-btn-accent" onClick={openDirectInstall}>
										<GitBranch className="mr-2 h-4 w-4" />
										Install from GitHub
									</Button>
								</div>
							) : (
								<Table className="admin-list-table">
									<TableHeader>
										<TableRow>
											<TableHead>Plugin</TableHead>
											<TableHead className="w-28">Security</TableHead>
											<TableHead className="w-36">Where it runs</TableHead>
											<TableHead className="w-20">Version</TableHead>
											<TableHead className="w-24">Site active</TableHead>
											<TableHead className="w-32 text-right">Actions</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{plugins.map((plugin) => {
											const manifest = plugin.manifest as Partial<PluginManifest> | null;
											const hasSettings =
												Boolean(manifest?.settings) && Object.keys(manifest?.settings ?? {}).length > 0;
											const isRunnable = Boolean(plugin.runnable);
											const isActive = plugin.siteStatus === "active";
											const isErrorDisabled = plugin.siteStatus === "error_disabled";
											const canUpdate = plugin.source === "marketplace" || plugin.source === "github_direct";
											const score = typeof plugin.securityScore === "number" ? plugin.securityScore : 1;

											return (
												<TableRow key={plugin.id}>
													<TableCell className="max-w-0 whitespace-normal">
														<div className="min-w-0 space-y-1">
															<div className="flex flex-wrap items-center gap-2">
																<span className="truncate font-medium text-npb-text-primary">
																	{plugin.name}
																</span>
																<Badge variant="outline" className="text-xs">
																	{sourceLabel(plugin.source)}
																</Badge>
																{isErrorDisabled ? (
																	<Badge variant="outline" className="border-rose-500/40 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
																		<AlertTriangle className="mr-1 h-3 w-3" />
																		Paused (errors)
																	</Badge>
																) : null}
															</div>
															{plugin.description ? (
																<div className="line-clamp-2 text-sm text-npb-text-secondary">
																	{plugin.description}
																</div>
															) : null}
															{plugin.siteLastError || plugin.lastError ? (
																<p className="text-xs text-rose-600 dark:text-rose-400">
																	{plugin.siteLastError ?? plugin.lastError}
																</p>
															) : null}
														</div>
													</TableCell>
													<TableCell>
														<Badge variant="outline" className={`text-xs ${securityScoreTone(score)}`}>
															<ShieldCheck className="mr-1 h-3 w-3" />
															{score}/10
														</Badge>
													</TableCell>
													<TableCell className="text-sm text-npb-text-secondary">
														{describePluginRunsWhen(plugin.runsWhen)}
													</TableCell>
													<TableCell className="text-sm tabular-nums text-npb-text-secondary">
														{plugin.version}
													</TableCell>
													<TableCell>
														<Switch
															checked={isActive}
															disabled={!isRunnable || !activeSiteId || anyPending}
															aria-label={`Toggle ${plugin.name}`}
															title={
																!isRunnable
																	? "No runnable plugin package on disk"
																	: !activeSiteId
																		? "Select a site to enable plugins"
																		: undefined
															}
															onCheckedChange={(checked) =>
																toggleMutation.mutate({ plugin, enable: checked })
															}
														/>
													</TableCell>
													<TableCell className="text-right">
														<div className="inline-flex items-center justify-end gap-1">
															{hasSettings ? (
																<Button
																	type="button"
																	variant="ghost"
																	size="sm"
																	className="h-9 w-9 p-0"
																	disabled={!activeSiteId || anyPending}
																	aria-label={`Settings for ${plugin.name}`}
																	title={!activeSiteId ? "Select a site first" : "Configure settings"}
																	onClick={() => setSettingsTarget(plugin)}
																>
																	<SlidersHorizontal className="h-4 w-4" />
																</Button>
															) : null}
															{canUpdate ? (
																<Button
																	type="button"
																	variant="ghost"
																	size="sm"
																	className="h-9 w-9 p-0"
																	disabled={anyPending}
																	aria-label={`Update ${plugin.name}`}
																	title="Check for update"
																	onClick={() => updateMutation.mutate({ plugin })}
																>
																	<RefreshCw className="h-4 w-4" />
																</Button>
															) : null}
															<Button
																type="button"
																variant="ghost"
																size="sm"
																className="h-9 w-9 p-0"
																disabled={anyPending}
																aria-label={`Remove ${plugin.name}`}
																onClick={() => setRemoveTarget(plugin)}
															>
																<Trash2 className="h-4 w-4" />
															</Button>
														</div>
													</TableCell>
												</TableRow>
											);
										})}
									</TableBody>
								</Table>
							)}
						</TabsContent>

						<TabsContent value="marketplace">
							<MarketplaceTab
								installedSlugs={installedSlugs}
								onStagedForInstall={openMarketplaceConsent}
								onOpenDirectGithub={openDirectInstall}
							/>
						</TabsContent>
					</Tabs>
				</CardContent>
			</Card>

			<InstallPluginDialog
				open={installOpen}
				onOpenChange={(open) => {
					setInstallOpen(open);
					if (!open) setStagedPreview(null);
				}}
				initialPreview={stagedPreview}
			/>

			<PluginSettingsDialog
				plugin={settingsTarget}
				siteId={activeSiteId}
				onClose={() => setSettingsTarget(null)}
			/>

			<Dialog open={pendingApproval !== null} onOpenChange={(open) => (!open ? setPendingApproval(null) : undefined)}>
				{pendingApproval ? (
					<DialogContent className="max-w-lg">
						<DialogHeader>
							<DialogTitle className="flex items-center gap-2 text-xl">
								<AlertTriangle className="h-5 w-5 text-amber-600" />
								New permissions required for {pendingApproval.pluginName}
							</DialogTitle>
							<DialogDescription>
								Version {pendingApproval.preview.manifest.version} requests additional permissions. Review and approve before updating.
							</DialogDescription>
						</DialogHeader>
						<div className="max-h-[60vh] space-y-3 overflow-y-auto py-2 text-sm">
							{pendingApproval.diff.addedResources.length > 0 ? (
								<div>
									<p className="font-medium text-npb-text-primary">Added resource scopes</p>
									<ul className="mt-1 space-y-1 font-mono text-xs text-npb-text-secondary">
										{pendingApproval.diff.addedResources.map((scope) => (
											<li key={scope}>+ {scope}</li>
										))}
									</ul>
								</div>
							) : null}
							{pendingApproval.diff.addedNetworkDomains.length > 0 ? (
								<div>
									<p className="font-medium text-npb-text-primary">Added outbound domains</p>
									<ul className="mt-1 space-y-1 font-mono text-xs text-npb-text-secondary">
										{pendingApproval.diff.addedNetworkDomains.map((domain) => (
											<li key={domain}>+ {domain}</li>
										))}
									</ul>
								</div>
							) : null}
							{pendingApproval.diff.fsNewlyEnabled ? (
								<p className="text-amber-700 dark:text-amber-300">
									Requests sandbox filesystem access (previously off).
								</p>
							) : null}
						</div>
						<DialogFooter>
							<Button type="button" variant="outline" onClick={() => setPendingApproval(null)}>
								Cancel
							</Button>
							<Button
								type="button"
								className="npb-btn-accent"
								disabled={updateMutation.isPending}
								onClick={() => {
									const target = plugins.find((p) => p.id === pendingApproval.pluginId);
									if (!target) return;
									updateMutation.mutate({
										plugin: target,
										stagingId: pendingApproval.stagingId,
										approveExpandedCapabilities: true,
									});
								}}
							>
								{updateMutation.isPending ? "Updating..." : "Approve & update"}
							</Button>
						</DialogFooter>
					</DialogContent>
				) : null}
			</Dialog>

			<AlertDialog
				open={removeTarget !== null}
				onOpenChange={(open) => {
					if (!open && !removeMutation.isPending) setRemoveTarget(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{removeTarget ? `Remove ${removeTarget.name}?` : "Remove this plugin?"}
						</AlertDialogTitle>
						<AlertDialogDescription>
							This turns off the plugin across all sites, stops its sandbox, and moves its files to trash.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={removeMutation.isPending}>Cancel</AlertDialogCancel>
						<AlertDialogAction
							disabled={removeMutation.isPending || !removeTarget}
							className="bg-red-600 hover:bg-red-700"
							onClick={(event) => {
								event.preventDefault();
								if (removeTarget) removeMutation.mutate(removeTarget);
							}}
						>
							{removeMutation.isPending ? "Removing..." : "Remove"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</AdminLayout>
	);
}
