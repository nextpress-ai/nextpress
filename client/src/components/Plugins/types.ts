import type {
	PluginCapabilityDiff,
	PluginManifest,
	PluginScanReport,
	PluginSecurityScoreBreakdown,
	PluginSiteStatus,
	PluginSource,
} from "@shared/plugins";
import type { Plugin } from "@shared/schema-types";

export type InstalledPluginItem = Plugin & {
	runnable?: boolean;
	siteStatus?: PluginSiteStatus;
	siteFailureCount?: number;
	siteLastError?: string | null;
	siteSettings?: Record<string, unknown>;
	runtimeReady?: boolean;
};

export type StagedPluginPreviewPayload = {
	stagingId: string;
	source: PluginSource;
	marketplaceSlug: string | null;
	repoUrl: string | null;
	commitSha: string | null;
	contentHash: string;
	manifest: PluginManifest;
	scanReport: PluginScanReport;
	securityScore: PluginSecurityScoreBreakdown;
};

export type MarketplacePluginSummary = {
	id: string;
	slug: string;
	name: string;
	description: string;
	repoUrl: string;
	pricingType: string;
	latestVersion: string;
	installCount: number;
	avgRating: number;
	ratingCount: number;
	securityScore: number;
	status: string;
};

export type PendingUpdateApproval = {
	pluginId: string;
	pluginName: string;
	stagingId: string;
	diff: PluginCapabilityDiff;
	preview: StagedPluginPreviewPayload;
};
