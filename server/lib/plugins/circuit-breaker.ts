import { PLUGIN_LIMITS } from "@shared/plugins";

export type CircuitBreakerRecordResult = {
	tripped: boolean;
	failureCount: number;
};

export type PluginCircuitBreaker = {
	recordFailure: (params: { pluginId: string; siteId: string; nowMs?: number }) => CircuitBreakerRecordResult;
	reset: (params: { pluginId: string; siteId: string }) => void;
	getFailureCount: (params: { pluginId: string; siteId: string; nowMs?: number }) => number;
};

/**
 * Sliding-window failure tracker per `(pluginId, siteId)`.
 * Trips when a plugin crashes or times out 5 times within 60 seconds so broken code is auto-disabled.
 */
export function createPluginCircuitBreaker(options?: {
	threshold?: number;
	windowMs?: number;
}): PluginCircuitBreaker {
	const threshold = options?.threshold ?? PLUGIN_LIMITS.CIRCUIT_BREAKER_THRESHOLD;
	const windowMs = options?.windowMs ?? PLUGIN_LIMITS.CIRCUIT_BREAKER_WINDOW_MS;
	const buckets = new Map<string, number[]>();

	const makeKey = (pluginId: string, siteId: string): string => `${pluginId}:${siteId}`;

	const prune = (timestamps: number[], nowMs: number): number[] => {
		const cutoff = nowMs - windowMs;
		return timestamps.filter((ts) => ts >= cutoff);
	};

	return {
		recordFailure: ({ pluginId, siteId, nowMs = Date.now() }) => {
			const key = makeKey(pluginId, siteId);
			const next = [...prune(buckets.get(key) ?? [], nowMs), nowMs];
			buckets.set(key, next);
			return {
				tripped: next.length >= threshold,
				failureCount: next.length,
			};
		},

		reset: ({ pluginId, siteId }) => {
			buckets.delete(makeKey(pluginId, siteId));
		},

		getFailureCount: ({ pluginId, siteId, nowMs = Date.now() }) => {
			const key = makeKey(pluginId, siteId);
			const active = prune(buckets.get(key) ?? [], nowMs);
			if (active.length === 0) {
				buckets.delete(key);
			} else {
				buckets.set(key, active);
			}
			return active.length;
		},
	};
}
