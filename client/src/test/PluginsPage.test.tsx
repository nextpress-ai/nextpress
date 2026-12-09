import type { ReactNode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi, beforeEach } from "vitest";
import Plugins from "@/pages/Plugins";
import type { InstalledPluginItem } from "@/components/Plugins/types";

const apiRequest = vi.fn();
const fetchMock = vi.fn();

vi.mock("@/lib/queryClient", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/queryClient")>();
	return {
		...actual,
		apiRequest: (...args: unknown[]) => apiRequest(...args),
	};
});

vi.mock("@/lib/sonner-toast", () => ({
	showSuccessToast: vi.fn(),
	showErrorToast: vi.fn(),
	resolvePluginError: () => "Could not update plugins. Please try again.",
}));

vi.mock("@/hooks/useActiveSite", () => ({
	useOptionalActiveSite: () => ({
		activeSiteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
	}),
}));

vi.mock("@/components/AdminLayout", () => ({
	AdminLayout: ({
		children,
		title,
		actions,
	}: {
		children: ReactNode;
		title: string;
		actions?: ReactNode;
	}) => (
		<div>
			<h1>{title}</h1>
			{actions}
			{children}
		</div>
	),
}));

const sampleRunnablePlugin: InstalledPluginItem = {
	id: "11111111-1111-4111-8111-111111111111",
	slug: "sample-reading-time",
	name: "Reading Time",
	description: "Adds estimated reading time to posts.",
	runsWhen: "rendering",
	authorId: "22222222-2222-4222-8222-222222222222",
	status: "inactive",
	version: "1.0.0",
	requires: ">=1.0.0",
	source: "builtin",
	marketplaceSlug: null,
	repoUrl: null,
	commitSha: null,
	contentHash: "abc123",
	manifest: {
		schemaVersion: 1,
		slug: "sample-reading-time",
		name: "Reading Time",
		version: "1.0.0",
		description: "Adds estimated reading time to posts.",
		author: { name: "Nextpress" },
		requiresNextpress: ">=1.0.0",
		entry: "index.ts",
		runsWhen: "rendering",
		hooks: { actions: ["post.published"], filters: ["content.render"] },
		capabilities: {
			resources: [{ scope: "posts:read", reason: "Reads post words." }],
			network: { enabled: false, domains: [], reason: "" },
			fs: { enabled: false, reason: "" },
		},
		assets: ["badge.txt"],
		settings: {
			wordsPerMinute: {
				type: "number",
				label: "Reading speed",
				default: 200,
				min: 50,
				max: 1000,
			},
		},
	},
	scanReport: {},
	securityScore: 10,
	runtimeTier: "wasm",
	grantedCapabilities: { resources: ["posts:read"], network: { enabled: false, domains: [] }, fs: { enabled: false } },
	installPath: "/app/external/plugins/sample-reading-time",
	lastError: null,
	isPaid: false,
	price: 0,
	currency: "USD",
	settings: {},
	createdAt: new Date("2026-01-01"),
	updatedAt: new Date("2026-01-01"),
	other: {},
	runnable: true,
	siteStatus: "inactive",
	siteFailureCount: 0,
	siteLastError: null,
	siteSettings: { wordsPerMinute: 200 },
	runtimeReady: false,
};

function renderPage(plugins: InstalledPluginItem[] = []) {
	fetchMock.mockImplementation(async (url: string) => {
		if (String(url).includes("/api/plugins/marketplace")) {
			return {
				ok: true,
				json: async () => ({ configured: false, plugins: [] }),
			};
		}
		return {
			ok: true,
			json: async () => plugins,
		};
	});
	vi.stubGlobal("fetch", fetchMock);

	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={client}>
			<Plugins />
		</QueryClientProvider>,
	);
}

describe("Plugins page", () => {
	beforeEach(() => {
		apiRequest.mockReset();
		fetchMock.mockReset();
	});

	it("shows empty state with direct GitHub install button", async () => {
		renderPage([]);
		expect(await screen.findByText("No plugins installed yet.")).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: /Install from GitHub/i }).length).toBeGreaterThan(0);
	});

	it("renders runnable plugin with security score, per-site toggle switch, and settings button", async () => {
		const user = userEvent.setup();
		apiRequest.mockResolvedValue({
			json: async () => ({ ...sampleRunnablePlugin, siteStatus: "active" }),
		});

		renderPage([sampleRunnablePlugin]);
		expect(await screen.findByText("Reading Time")).toBeInTheDocument();
		expect(screen.getByText("10/10")).toBeInTheDocument();
		expect(screen.getByText("On published pages")).toBeInTheDocument();

		const toggle = screen.getByRole("switch", { name: "Toggle Reading Time" });
		await user.click(toggle);
		await waitFor(() => {
			expect(apiRequest).toHaveBeenCalledWith(
				"POST",
				`/api/plugins/${sampleRunnablePlugin.id}/activate`,
				{ siteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
			);
		});
	});

	it("opens settings dialog compiled from manifest fields and saves settings", async () => {
		const user = userEvent.setup();
		apiRequest.mockResolvedValue({
			json: async () => ({ settings: { wordsPerMinute: 250 } }),
		});

		renderPage([sampleRunnablePlugin]);
		await screen.findByText("Reading Time");
		await user.click(screen.getByRole("button", { name: "Settings for Reading Time" }));

		const dialog = await screen.findByRole("dialog");
		const input = within(dialog).getByLabelText(/Reading speed/i);
		await user.clear(input);
		await user.type(input, "250");
		await user.click(within(dialog).getByRole("button", { name: "Save settings" }));

		await waitFor(() => {
			expect(apiRequest).toHaveBeenCalledWith(
				"PUT",
				`/api/plugins/${sampleRunnablePlugin.id}/settings`,
				{
					siteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
					settings: { wordsPerMinute: 250 },
				},
			);
		});
	});
});
