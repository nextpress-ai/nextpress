import { useState, type JSX } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, GitBranch, Search, ShieldCheck, Star, Store } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { apiRequest } from "@/lib/queryClient";
import { resolvePluginError, showErrorToast } from "@/lib/sonner-toast";
import { securityScoreTone } from "./InstallPluginDialog";
import type { MarketplacePluginSummary, StagedPluginPreviewPayload } from "./types";

type MarketplaceResponse = {
	configured: boolean;
	plugins: MarketplacePluginSummary[];
	total?: number;
	message?: string;
};

type MarketplaceTabProps = {
	installedSlugs: ReadonlySet<string>;
	onStagedForInstall: (preview: StagedPluginPreviewPayload) => void;
	onOpenDirectGithub: () => void;
};

/**
 * Nextpress Cloud Marketplace browser inside the admin Plugins screen.
 * Downloads stored package copies from Nextpress Cloud and hands staged previews to the consent dialog.
 */
export function MarketplaceTab({
	installedSlugs,
	onStagedForInstall,
	onOpenDirectGithub,
}: MarketplaceTabProps): JSX.Element {
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<"installs" | "rating" | "score" | "newest">("installs");

	const { data, isLoading } = useQuery<MarketplaceResponse>({
		queryKey: ["/api/plugins/marketplace", query, sort],
		queryFn: async () => {
			const params = new URLSearchParams({ sort });
			if (query.trim()) params.set("q", query.trim());
			const res = await fetch(`/api/plugins/marketplace?${params.toString()}`, {
				credentials: "include",
			});
			return (await res.json()) as MarketplaceResponse;
		},
	});

	const stageMutation = useMutation({
		mutationFn: async (plugin: MarketplacePluginSummary) => {
			const res = await apiRequest("POST", "/api/plugins/preview-install", {
				source: "marketplace",
				slug: plugin.slug,
				version: plugin.latestVersion,
			});
			return (await res.json()) as StagedPluginPreviewPayload;
		},
		onSuccess: (preview) => {
			onStagedForInstall(preview);
		},
		onError: (error: unknown) => {
			showErrorToast(resolvePluginError(error));
		},
	});

	const items = data?.plugins ?? [];

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center gap-3">
				<div className="relative min-w-[220px] flex-1">
					<Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-npb-text-muted" />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="Search Nextpress Marketplace plugins..."
						className="pl-9"
					/>
				</div>
				<Select value={sort} onValueChange={(v) => setSort(v as typeof sort)}>
					<SelectTrigger className="w-44">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="installs">Most installed</SelectItem>
						<SelectItem value="rating">Highest rated</SelectItem>
						<SelectItem value="score">Security score</SelectItem>
						<SelectItem value="newest">Newest</SelectItem>
					</SelectContent>
				</Select>
			</div>

			{isLoading ? (
				<div role="status" className="py-12 text-center text-sm text-npb-text-muted">
					Loading marketplace catalog...
				</div>
			) : data && !data.configured ? (
				<div className="py-12 text-center">
					<Store className="mx-auto mb-3 h-8 w-8 text-npb-text-muted" aria-hidden />
					<p className="font-medium text-npb-text-primary">Nextpress Cloud Marketplace is not connected.</p>
					<p className="mx-auto mt-1 max-w-md text-sm text-npb-text-muted">
						Set NEXTPRESS_CLOUD_URL to browse verified plugins, or install directly from any public or private GitHub repository.
					</p>
					<Button className="mt-4 npb-btn-accent" onClick={onOpenDirectGithub}>
						<GitBranch className="mr-2 h-4 w-4" />
						Install from GitHub URL
					</Button>
				</div>
			) : items.length === 0 ? (
				<div className="py-12 text-center">
					<Store className="mx-auto mb-3 h-8 w-8 text-npb-text-muted" aria-hidden />
					<p className="text-npb-text-primary">No plugins found in the catalog yet.</p>
					<p className="mt-1 text-sm text-npb-text-muted">
						Try a different search or install a plugin from its GitHub repository URL.
					</p>
				</div>
			) : (
				<div className="divide-y divide-npb-divider">
					{items.map((item) => {
						const alreadyInstalled = installedSlugs.has(item.slug);
						const stagingThis = stageMutation.isPending && stageMutation.variables?.slug === item.slug;

						return (
							<div key={item.id} className="flex flex-wrap items-start justify-between gap-4 py-4">
								<div className="min-w-0 flex-1 space-y-1">
									<div className="flex flex-wrap items-center gap-2">
										<span className="font-medium text-npb-text-primary">{item.name}</span>
										<span className="text-xs tabular-nums text-npb-text-muted">v{item.latestVersion}</span>
										<Badge variant="outline" className="text-xs">
											{item.pricingType === "free" ? "Free" : item.pricingType}
										</Badge>
										<Badge variant="outline" className={`text-xs ${securityScoreTone(item.securityScore)}`}>
											<ShieldCheck className="mr-1 h-3 w-3" />
											{item.securityScore}/10
										</Badge>
									</div>
									<p className="text-sm text-npb-text-secondary">{item.description}</p>
									<div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-npb-text-muted">
										<span className="inline-flex items-center gap-1 tabular-nums">
											<Download className="h-3.5 w-3.5" />
											{item.installCount} installs
										</span>
										<span className="inline-flex items-center gap-1 tabular-nums">
											<Star className="h-3.5 w-3.5" />
											{item.ratingCount > 0 ? `${item.avgRating.toFixed(1)} (${item.ratingCount})` : "No reviews yet"}
										</span>
									</div>
								</div>

								<Button
									type="button"
									variant={alreadyInstalled ? "outline" : "default"}
									className={alreadyInstalled ? undefined : "npb-btn-accent"}
									disabled={alreadyInstalled || stageMutation.isPending}
									title={alreadyInstalled ? "Already installed on this server" : undefined}
									onClick={() => stageMutation.mutate(item)}
								>
									{alreadyInstalled ? "Installed" : stagingThis ? "Checking..." : "Install"}
								</Button>
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
