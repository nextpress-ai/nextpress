import type {
	PluginCapabilityDiff,
	PluginGrantedCapabilities,
	PluginManifest,
} from "./types";

/**
 * Compares previously approved capabilities against a new version's manifest.
 * Any newly added resource scope, network enablement, domain, or filesystem access requires admin re-approval.
 */
export function diffPluginCapabilities({
	granted,
	nextManifest,
}: {
	granted: PluginGrantedCapabilities;
	nextManifest: PluginManifest;
}): PluginCapabilityDiff {
	const prevResources = new Set(granted.resources);
	const nextResources = new Set(nextManifest.capabilities.resources.map((item) => item.scope));

	const addedResources = [...nextResources].filter((scope) => !prevResources.has(scope));
	const removedResources = [...prevResources].filter((scope) => !nextResources.has(scope));

	const prevDomains = new Set(granted.network.domains.map((domain) => domain.toLowerCase()));
	const nextDomains = nextManifest.capabilities.network.enabled
		? nextManifest.capabilities.network.domains.map((domain) => domain.toLowerCase())
		: [];

	const networkNewlyEnabled = !granted.network.enabled && nextManifest.capabilities.network.enabled;
	const addedNetworkDomains = nextDomains.filter((domain) => !prevDomains.has(domain));
	const fsNewlyEnabled = !granted.fs.enabled && nextManifest.capabilities.fs.enabled;

	const requiresReapproval =
		addedResources.length > 0 ||
		networkNewlyEnabled ||
		addedNetworkDomains.length > 0 ||
		fsNewlyEnabled;

	return {
		addedResources,
		removedResources,
		networkNewlyEnabled,
		addedNetworkDomains,
		fsNewlyEnabled,
		requiresReapproval,
	};
}
