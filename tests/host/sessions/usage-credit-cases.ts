import { events, snapshot, dispatch, query } from "../app-fixture.ts";
import { WorkspaceModels } from "../../../src/harness/models/workspace-models.ts";
import { codexAuth } from "../../harness/models/usage/fixtures.ts";
import { expect, it, vi } from "vitest";

function mockCodexAuth() {
	return vi.spyOn(WorkspaceModels.prototype, "getAuth").mockImplementation(async provider => provider === "openai-codex" ? codexAuth : undefined);
}

it("重置卡消费指定卡片并刷新共享缓存，不写入会话或暴露凭据", async () => {
	using _auth = mockCodexAuth();
	let consumed = false;
	const posts: unknown[] = [];
	using fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, request) => {
		const url = String(input);
		if (url.endsWith("/consume")) {
			posts.push(JSON.parse(String(request?.body)));
			consumed = true;
			return Response.json({ code: "reset", windows_reset: 1 });
		}
		if (url.endsWith("/wham/usage")) return Response.json({ plan_type: "pro", rate_limit_reset_credits: { available_count: consumed ? 1 : 2 } });
		if (url.endsWith("/rate-limit-reset-credits")) return Response.json({ available_count: consumed ? 1 : 2, credits: (consumed ? ["credit-1"] : ["credit-1", "credit-2"]).map((id) => ({
			id, status: "available", granted_at: "2026-10-01T00:00:00Z", expires_at: "2026-11-01T00:00:00Z",
		})) });
		throw new Error(`Unexpected URL: ${url}`);
	});
	const before = snapshot();
	expect(await query({ query: "usage" })).toMatchObject({ providers: [{ resetCredits: { availableCount: 2 } }] });
	const result = await dispatch({ action: "consumeCodexCredit", creditId: "credit-2", requestId: "b04ceaf7-45ef-4cea-93af-78acf5c56ddf" });
	expect(posts).toEqual([{ credit_id: "credit-2", redeem_request_id: "b04ceaf7-45ef-4cea-93af-78acf5c56ddf" }]);
	expect(result).toMatchObject({ outcome: "reset", usage: { providers: [{ id: "openai-codex", resetCredits: { availableCount: 1 } }] } });
	const calls = fetchMock.mock.calls.length;
	expect(await query({ query: "usage" })).toEqual(result.usage);
	expect(fetchMock).toHaveBeenCalledTimes(calls);
	expect(snapshot().inputHistory).toEqual(before.inputHistory);
	expect(snapshot().entries).toEqual(before.entries);
	expect(JSON.stringify({ result, events })).not.toContain(codexAuth.auth.apiKey);
});

it("兑换已确认后取消刷新，仍返回明确兑换结果且不替换当前面板", async () => {
	using _auth = mockCodexAuth();
	const refreshing = Promise.withResolvers<void>();
	using fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, request) => {
		if (String(input).endsWith("/consume")) return Response.json({ code: "nothing_to_reset" });
		if (!String(input).endsWith("/usage")) return new Response("{}");
		const signal = request?.signal;
		if (!signal) throw new Error("缺少取消信号");
		refreshing.resolve();
		return new Promise<Response>((_resolve, reject) => {
			signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
		});
	});
	const consumed = dispatch({ action: "consumeCodexCredit", creditId: "credit-1", requestId: "confirmed" });
	await refreshing.promise;
	await dispatch({ action: "abort" });
	expect(await consumed).toEqual({ outcome: "nothing_to_reset" });
	expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/consume"))).toHaveLength(1);
});

it("重置卡失败只返回脱敏提示，不发送第二次兑换", async () => {
	using _auth = mockCodexAuth();
	using fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("private upstream response", { status: 503 }));
	await expect(dispatch({ action: "consumeCodexCredit", creditId: "credit-1", requestId: "retry-1" }))
		.rejects.toThrow("重置请求返回 HTTP 503。请刷新用量后重试同一张卡。");
	expect(fetchMock).toHaveBeenCalledTimes(1);
});
