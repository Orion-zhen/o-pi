import { afterEach, expect, it, vi } from "vitest";
import { UsageService } from "../../../../src/harness/models/usage/service.ts";
import { codexAuth, usageContext } from "./fixtures.ts";

const context = usageContext({ "openai-codex": codexAuth });
const request = { creditId: "card-1", requestId: "b04ceaf7-45ef-4cea-93af-78acf5c56ddf" };
const card = { id: request.creditId, status: "available", granted_at: "2026-10-01T00:00:00Z", expires_at: null };
const usage = (count: number) => Response.json({ plan_type: "pro", rate_limit_reset_credits: { available_count: count } });
const credits = (available: boolean) => Response.json({ available_count: available ? 1 : 0, credits: available ? [card] : [] });

afterEach(() => vi.restoreAllMocks());

it("兑换已送达但连接中断时不自动重试，重新打开用量不沿用旧余额", async () => {
	const service = new UsageService();
	let posts = 0;
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = String(input);
		if (url.endsWith("/usage")) return usage(posts ? 0 : 1);
		if (url.endsWith("/rate-limit-reset-credits")) return credits(posts === 0);
		if (url.endsWith("/consume") && init?.method === "POST") {
			posts++;
			throw new Error("连接中断");
		}
		throw new Error(`意外的请求: ${url}`);
	});
	expect((await service.load(context, false)).providers[0]).toMatchObject({ resetCredits: { credits: [{ id: request.creditId }] } });
	await expect(service.consumeCodexCredit(context, request)).rejects.toMatchObject({ code: "request_failed" });
	expect((await service.load(context, false)).providers[0]).toMatchObject({ resetCredits: { availableCount: 0, credits: [] } });
	expect(posts).toBe(1);
});

it("兑换期间已有的刷新晚于兑换完成时，旧的卡片列表不会覆盖新余额", async () => {
	const service = new UsageService();
	const started = Promise.withResolvers<void>();
	const stale = Promise.withResolvers<Response>();
	let consumed = false;
	let holdDetails = false;
	vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
		const url = String(input);
		if (url.endsWith("/usage")) return usage(consumed ? 0 : 1);
		if (url.endsWith("/consume")) {
			consumed = true;
			return Response.json({ code: "reset" });
		}
		if (url.endsWith("/rate-limit-reset-credits")) {
			if (!holdDetails || consumed) return credits(!consumed);
			started.resolve();
			return stale.promise;
		}
		throw new Error(`意外的请求: ${url}`);
	});
	expect((await service.load(context, false)).providers[0]).toMatchObject({ resetCredits: { credits: [{ id: request.creditId }] } });
	holdDetails = true;
	const pending = service.load(context, true);
	await started.promise;
	await service.consumeCodexCredit(context, request);
	const fresh = await service.load(context, true);
	expect(fresh.providers[0]).toMatchObject({ resetCredits: { availableCount: 0, credits: [] } });
	stale.resolve(credits(true));
	await pending;
	expect((await service.load(context, false)).providers[0]).toMatchObject({ resetCredits: { availableCount: 0, credits: [] } });
});
