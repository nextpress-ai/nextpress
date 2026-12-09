import { useState, type JSX } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, GitBranch, Globe, Lock, ShieldCheck } from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest } from "@/lib/queryClient";
import { resolvePluginError, showErrorToast, showSuccessToast } from "@/lib/sonner-toast";
import type { StagedPluginPreviewPayload } from "./types";

type InstallPluginDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Optional pre-staged preview (for Marketplace installs). */
	initialPreview?: StagedPluginPreviewPayload | null;
};

export function securityScoreTone(score: number): string {
	if (score >= 8) return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
	if (score >= 5) return "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300";
	if (score >= 3) return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
	return "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300";
}

function InstallPluginWizardBody({
	initialPreview,
	onClose,
}: {
	initialPreview?: StagedPluginPreviewPayload | null;
	onClose: () => void;
}): JSX.Element {
	const queryClient = useQueryClient();
	const [repoUrl, setRepoUrl] = useState("");
	const [ref, setRef] = useState("");
	const [githubToken, setGithubToken] = useState("");
	const [preview, setPreview] = useState<StagedPluginPreviewPayload | null>(initialPreview ?? null);

	const previewMutation = useMutation({
		mutationFn: async () => {
			const response = await apiRequest("POST", "/api/plugins/preview-install", {
				source: "github_direct",
				repoUrl: repoUrl.trim(),
				ref: ref.trim() || undefined,
				githubToken: githubToken.trim() || undefined,
			});
			return (await response.json()) as StagedPluginPreviewPayload;
		},
		onSuccess: (staged) => {
			setGithubToken("");
			setPreview(staged);
		},
		onError: (error: unknown) => {
			showErrorToast(resolvePluginError(error));
		},
	});

	const commitMutation = useMutation({
		mutationFn: async (stagingId: string) => {
			const response = await apiRequest("POST", "/api/plugins/install", { stagingId });
			return response.json();
		},
		onSuccess: () => {
			showSuccessToast(
				`${preview?.manifest.name ?? "Plugin"} installed. Enable it per site when ready.`,
			);
			queryClient.invalidateQueries({ queryKey: ["/api/plugins"] });
			onClose();
		},
		onError: (error: unknown) => {
			showErrorToast(resolvePluginError(error));
		},
	});

	const busy = previewMutation.isPending || commitMutation.isPending;

	if (!preview) {
		return (
			<DialogContent className="max-w-lg" showCloseButton={!busy}>
				<form
					className="contents"
					onSubmit={(event) => {
						event.preventDefault();
						if (!repoUrl.trim()) {
							showErrorToast("Enter a GitHub repository URL.");
							return;
						}
						previewMutation.mutate();
					}}
				>
					<DialogHeader>
						<DialogTitle className="flex items-center gap-2 text-xl">
							<GitBranch className="h-5 w-5" />
							Install plugin from GitHub
						</DialogTitle>
						<DialogDescription>
							Nextpress downloads, scans, and previews permissions before anything is installed.
						</DialogDescription>
					</DialogHeader>

					<div className="max-h-[65vh] space-y-4 overflow-y-auto py-2">
						<div className="space-y-2">
							<Label htmlFor="plugin-repo-url">
								GitHub repository URL <span className="text-red-500">*</span>
							</Label>
							<Input
								id="plugin-repo-url"
								type="url"
								placeholder="https://github.com/owner/my-nextpress-plugin"
								value={repoUrl}
								onChange={(event) => setRepoUrl(event.target.value)}
								disabled={busy}
								autoFocus
							/>
						</div>

						<div className="space-y-2">
							<Label htmlFor="plugin-repo-ref">Tag, branch, or commit SHA (optional)</Label>
							<Input
								id="plugin-repo-ref"
								placeholder="v1.0.0 or main (pinned to exact commit SHA on install)"
								value={ref}
								onChange={(event) => setRef(event.target.value)}
								disabled={busy}
							/>
						</div>

						<div className="space-y-2">
							<Label htmlFor="plugin-github-token" className="flex items-center gap-1.5">
								<Lock className="h-3.5 w-3.5 text-npb-text-muted" />
								Private repository token (optional, single-use)
							</Label>
							<Input
								id="plugin-github-token"
								type="password"
								placeholder="ghp_..."
								value={githubToken}
								onChange={(event) => setGithubToken(event.target.value)}
								disabled={busy}
								autoComplete="off"
							/>
							<p className="text-xs text-npb-text-muted">
								Used once to download the archive over HTTPS. Never stored in Nextpress.
							</p>
						</div>
					</div>

					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose} disabled={busy}>
							Cancel
						</Button>
						<Button
							type="submit"
							className="npb-btn-accent"
							disabled={!repoUrl.trim() || busy}
							title={!repoUrl.trim() ? "Enter a GitHub repository URL first" : undefined}
						>
							{previewMutation.isPending ? "Scanning repository..." : "Scan & review permissions"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		);
	}

	const { manifest, scanReport, securityScore } = preview;
	const hasPermissions =
		manifest.capabilities.resources.length > 0 ||
		manifest.capabilities.network.enabled ||
		manifest.capabilities.fs.enabled;

	return (
		<DialogContent className="max-w-xl" showCloseButton={!busy}>
			<DialogHeader>
				<DialogTitle className="flex items-center gap-2 text-xl">
					<ShieldCheck className="h-5 w-5" />
					Review permissions for {manifest.name}
				</DialogTitle>
				<DialogDescription>
					Version {manifest.version} by {manifest.author.name}. Runs in an isolated WASM sandbox and starts off.
				</DialogDescription>
			</DialogHeader>

			<div className="max-h-[65vh] divide-y divide-npb-divider overflow-y-auto py-2 text-sm">
				<div className="flex flex-wrap items-center justify-between gap-2 pb-3">
					<div className="flex items-center gap-2">
						<Badge variant="outline" className={securityScoreTone(securityScore.score)}>
							Security score: {securityScore.score}/10
						</Badge>
						<Badge variant="outline">
							{preview.source === "marketplace" ? "Marketplace copy" : "Direct GitHub (unverified)"}
						</Badge>
					</div>
					{preview.commitSha ? (
						<span className="font-mono text-xs text-npb-text-muted">
							commit {preview.commitSha.slice(0, 8)}
						</span>
					) : null}
				</div>

				<div className="space-y-2 py-3">
					<p className="font-medium text-npb-text-primary">Requested permissions</p>
					{!hasPermissions ? (
						<p className="flex items-center gap-2 text-npb-text-secondary">
							<CheckCircle2 className="h-4 w-4 text-emerald-600" />
							No content, network, or filesystem permissions requested.
						</p>
					) : (
						<ul className="space-y-2">
							{manifest.capabilities.resources.map((res) => (
								<li key={res.scope} className="rounded-md border border-npb-divider px-3 py-2">
									<div className="font-mono text-xs font-medium text-npb-text-primary">{res.scope}</div>
									<div className="mt-0.5 text-xs text-npb-text-secondary">{res.reason}</div>
								</li>
							))}
							{manifest.capabilities.network.enabled ? (
								<li className="rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2">
									<div className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
										<Globe className="h-3.5 w-3.5" />
										Outbound network ({manifest.capabilities.network.domains.join(", ")})
									</div>
									<div className="mt-0.5 text-xs text-npb-text-secondary">
										{manifest.capabilities.network.reason}
									</div>
								</li>
							) : null}
							{manifest.capabilities.fs.enabled ? (
								<li className="rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2">
									<div className="font-medium text-amber-700 dark:text-amber-300">
										Sandbox filesystem access
									</div>
									<div className="mt-0.5 text-xs text-npb-text-secondary">
										{manifest.capabilities.fs.reason}
									</div>
								</li>
							) : null}
						</ul>
					)}
				</div>

				{scanReport.warnings.length > 0 ? (
					<div className="space-y-2 py-3">
						<p className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
							<AlertTriangle className="h-4 w-4" />
							Static scan notices ({scanReport.warnings.length})
						</p>
						<ul className="space-y-1 text-xs text-npb-text-secondary">
							{scanReport.warnings.map((warn, idx) => (
								<li key={`${warn.code}-${idx}`}>• {warn.message}</li>
							))}
						</ul>
					</div>
				) : null}

				<div className="space-y-1.5 pt-3">
					<p className="font-medium text-npb-text-primary">Score breakdown</p>
					<ul className="space-y-1 text-xs text-npb-text-secondary">
						{securityScore.factors.map((factor, idx) => (
							<li key={`${factor.code}-${idx}`}>• {factor.reason}</li>
						))}
					</ul>
				</div>
			</div>

			<DialogFooter>
				{!initialPreview ? (
					<Button type="button" variant="outline" onClick={() => setPreview(null)} disabled={busy}>
						Back
					</Button>
				) : (
					<Button type="button" variant="outline" onClick={onClose} disabled={busy}>
						Cancel
					</Button>
				)}
				<Button
					type="button"
					className="npb-btn-accent"
					disabled={busy}
					onClick={() => commitMutation.mutate(preview.stagingId)}
				>
					{commitMutation.isPending ? "Installing..." : "Approve & install"}
				</Button>
			</DialogFooter>
		</DialogContent>
	);
}

/**
 * Multi-step install & permission consent dialog for both Marketplace and direct GitHub URL plugins.
 */
export function InstallPluginDialog({
	open,
	onOpenChange,
	initialPreview,
}: InstallPluginDialogProps): JSX.Element {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			{open ? (
				<InstallPluginWizardBody
					key={initialPreview?.stagingId ?? "direct-github"}
					initialPreview={initialPreview}
					onClose={() => onOpenChange(false)}
				/>
			) : null}
		</Dialog>
	);
}
