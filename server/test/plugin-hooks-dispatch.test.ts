import { afterEach, describe, expect, it, vi } from "vitest";
import hooks from "../hooks";

const flushMicrotasks = async () => {
	await new Promise((resolve) => setTimeout(resolve, 10));
};

describe("Plugin hook dispatch and siteId resolution", () => {
	afterEach(() => {
		hooks.attachPluginDispatcher(null);
	});

	it("resolves siteId from blogId for publish_post and save_post on blog posts", async () => {
		const dispatchAction = vi.fn(async () => undefined);
		const applyFilter = vi.fn(async ({ value }: { value: string }) => value);

		hooks.attachPluginDispatcher(
			{ dispatchAction, applyFilter },
			async (args) => {
				const primary = args[0] as { blogId?: string } | undefined;
				if (primary?.blogId === "blog-1") return "site-alpha";
				return null;
			},
		);

		const post = {
			id: "post-42",
			blogId: "blog-1",
			title: "Hello World",
			status: "publish",
		};

		hooks.doAction("save_post", post);
		hooks.doAction("publish_post", post);
		await flushMicrotasks();

		expect(dispatchAction).toHaveBeenCalledTimes(2);
		expect(dispatchAction).toHaveBeenNthCalledWith(1, {
			hookName: "post.saved",
			siteId: "site-alpha",
			payload: expect.objectContaining({ id: "post-42", postId: "post-42", blogId: "blog-1" }),
		});
		expect(dispatchAction).toHaveBeenNthCalledWith(2, {
			hookName: "post.published",
			siteId: "site-alpha",
			payload: expect.objectContaining({ id: "post-42", postId: "post-42", blogId: "blog-1" }),
		});
	});

	it("routes page saves and publishes to page.saved and page.published using direct siteId", async () => {
		const dispatchAction = vi.fn(async () => undefined);
		const applyFilter = vi.fn(async ({ value }: { value: string }) => value);
		const resolver = vi.fn(async () => "should-not-be-called");

		hooks.attachPluginDispatcher({ dispatchAction, applyFilter }, resolver);

		const page = {
			id: "page-7",
			siteId: "site-beta",
			title: "About Us",
			status: "publish",
		};

		hooks.doAction("save_post", page);
		hooks.doAction("publish_post", page);
		await flushMicrotasks();

		expect(resolver).not.toHaveBeenCalled();
		expect(dispatchAction).toHaveBeenCalledTimes(2);
		expect(dispatchAction).toHaveBeenNthCalledWith(1, {
			hookName: "page.saved",
			siteId: "site-beta",
			payload: expect.objectContaining({ id: "page-7", siteId: "site-beta" }),
		});
		expect(dispatchAction).toHaveBeenNthCalledWith(2, {
			hookName: "page.published",
			siteId: "site-beta",
			payload: expect.objectContaining({ id: "page-7", siteId: "site-beta" }),
		});
	});

	it("resolves siteId from postId for comments and ignores resolver errors gracefully", async () => {
		const dispatchAction = vi.fn(async () => undefined);
		const applyFilter = vi.fn(async ({ value }: { value: string }) => value);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

		hooks.attachPluginDispatcher(
			{ dispatchAction, applyFilter },
			async (args) => {
				const primary = args[0] as { postId?: string } | undefined;
				if (primary?.postId === "post-99") return "site-gamma";
				if (primary?.postId === "post-boom") throw new Error("lookup failed");
				return null;
			},
		);

		hooks.doAction("new_comment", { id: "comment-1", postId: "post-99", content: "Nice post" });
		hooks.doAction("new_comment", { id: "comment-2", postId: "post-boom", content: "Oops" });
		await flushMicrotasks();

		expect(dispatchAction).toHaveBeenCalledTimes(1);
		expect(dispatchAction).toHaveBeenCalledWith({
			hookName: "comment.created",
			siteId: "site-gamma",
			payload: expect.objectContaining({ id: "comment-1", postId: "post-99" }),
		});
		expect(errorSpy).toHaveBeenCalled();
		errorSpy.mockRestore();
	});
});
