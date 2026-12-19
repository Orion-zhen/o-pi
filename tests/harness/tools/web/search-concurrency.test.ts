import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";

import type { WebSearchResult } from "../../../../src/harness/tools/web/core/types.ts";
import type { WebHttpFetch } from "../../../../src/harness/tools/web/network/types.ts";
import { apiResponse, requestGate, useWebSearch } from "./search-fixture.ts";

const fixture = useWebSearch();
const { fetchImpl } = fixture;
const params = { query: "pi docs" };
const response = () => apiResponse("brave_api", [{ title: "Pi", url: "https://example.com/pi" }]);

function heldRequest() {
	const gate = requestGate();
	const fetch: WebHttpFetch = async (_url, init) => {
		await gate.wait();
		init.signal.throwIfAborted();
		return response();
	};
	return { ...gate, fetch };
}

function caller() {
	const controller = new AbortController();
	const joined = Promise.withResolvers<void>();
	const onUpdate = vi.fn(() => joined.resolve());
	const settled = vi.fn((result: WebSearchResult) => result);
	const search = () => fixture.runtime.search(params, { signal: controller.signal, onUpdate }).then(settled);
	return { search, controller, joined: joined.promise, onUpdate, settled };
}

describe("并发搜索共享请求", () => {
	it.each(["first", "second", "before-joining"] as const)("取消 %s 调用只结束自己的等待，其他调用继续使用原请求", async (cancelled) => {
		const gate = heldRequest();
		fetchImpl.mockImplementation(gate.fetch);
		const first = caller();
		const second = caller();
		const pending = first.search();
		await gate.started;
		if (cancelled === "before-joining") second.controller.abort();
		const other = second.search();
		if (cancelled !== "before-joining") await second.joined;
		const [aborted, active] = cancelled === "first" ? [first, second] as const : [second, first] as const;
		try {
			aborted.controller.abort();
			await vi.waitFor(() => expect(aborted.settled).toHaveBeenCalledWith(
				expect.objectContaining({ details: expect.objectContaining({ error: { code: "ABORTED", message: "websearch request was aborted." } }) }),
			));
			expect(fetchImpl.mock.calls[0]?.[1].signal.aborted).toBe(false);
		} finally {
			gate.release();
		}
		const updatesAtCancellation = aborted.onUpdate.mock.calls.length;
		const results = await Promise.all([pending, other]);
		expect(results[cancelled === "first" ? 1 : 0].details.status).toBe("success");
		expect(aborted.onUpdate).toHaveBeenCalledTimes(updatesAtCancellation);
		expect(active.onUpdate).toHaveBeenCalledWith(expect.objectContaining({ details: { status: "progress", phase: "parsing" } }));
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it("全部取消后立即重新搜索，不复用取消的请求，重试中的重复调用仍合并", async () => {
		const old = heldRequest();
		const joined = Promise.withResolvers<void>();
		const releaseNew = Promise.withResolvers<void>();
		fixture.config.primary_providers = ["brave_api", "exa_api", "tavily", "exa_mcp"];
		Object.assign(fixture.config.exa_api, { enabled: true, api_key: "exa-key" });
		fetchImpl.mockImplementationOnce(old.fetch).mockImplementation(async () => {
			await releaseNew.promise;
			return response();
		});
		const firstController = new AbortController();
		const secondController = new AbortController();
		const first = fixture.runtime.search(params, { signal: firstController.signal });
		await old.started;
		const second = fixture.runtime.search(params, { signal: secondController.signal, onUpdate: () => joined.resolve() });
		await joined.promise;
		firstController.abort();
		secondController.abort();
		try {
			expect(fetchImpl.mock.calls[0]?.[1].signal.aborted).toBe(true);
			const retried = fixture.runtime.search(params, {});
			await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
			old.release();
			await Promise.all([first, second]);
			await setImmediate();
			const repeatedJoined = Promise.withResolvers<void>();
			const repeated = fixture.runtime.search(params, { onUpdate: () => repeatedJoined.resolve() });
			await repeatedJoined.promise;
			releaseNew.resolve();
			const results = await Promise.all([retried, repeated]);
			expect(results.every((result) => result.details.status === "success")).toBe(true);
			expect(fetchImpl).toHaveBeenCalledTimes(2);
			expect(fetchImpl.mock.calls.every(([url]) => url.hostname === "api.search.brave.com")).toBe(true);
		} finally {
			old.release();
			releaseNew.resolve();
		}
	});

	it("取消搜索后关闭运行时，仍等待共享请求的传输清理", async () => {
		const gate = heldRequest();
		fetchImpl.mockImplementation(gate.fetch);
		const controller = new AbortController();
		const settled = vi.fn();
		const pending = fixture.runtime.search(params, { signal: controller.signal }).then(settled);
		await gate.started;
		controller.abort();
		try {
			await vi.waitFor(() => expect(settled).toHaveBeenCalled());
			const closed = vi.fn();
			const closing = fixture.runtime.close().then(closed);
			await setImmediate();
			expect(closed).not.toHaveBeenCalled();
			gate.release();
			await closing;
			expect(closed).toHaveBeenCalledOnce();
		} finally {
			gate.release();
			await pending;
		}
	});
});
