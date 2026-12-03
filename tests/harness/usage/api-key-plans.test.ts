import { afterEach, expect, it, vi } from "vitest";
import { renderUsage } from "../../../src/harness/usage/presentation/render.ts";
import { UsageService } from "../../../src/harness/usage/service.ts";
import { usageContext } from "./fixtures.ts";

const globalUrl = "https://www.minimax.io/v1/token_plan/remains";
const cnUrl = "https://www.minimax.cn/v1/token_plan/remains";
const goUrl = "https://opencode.ai/inference/go/v1/usage";
const credentials = {
	minimax: { source: "MINIMAX_API_KEY", auth: { apiKey: "global-key" } },
	"minimax-cn": { source: "MINIMAX_CN_API_KEY", auth: { apiKey: "cn-key" } },
	"opencode-go": { source: "OPENCODE_API_KEY", auth: { apiKey: "go-key" } },
};
const reset = "2026-12-05T05:00:00.000Z";
const weekReset = "2026-12-12T00:00:00.000Z";
const monthReset = "2027-01-01T00:00:00.000Z";
const goUsage = { usage: {
	rolling: { status: "ok", percent: 30, resetsAt: reset },
	weekly: { status: "rate-limited", percent: 100, resetsAt: weekReset },
	monthly: { status: "ok", percent: 0, resetsAt: monthReset },
} };
function mPlan(scale: boolean) {
	return { base_resp: { status_code: 0 }, model_remains: [{ model_name: "video" }, {
		model_name: "general", current_interval_status: scale ? 3 : 1, current_interval_remaining_percent: scale ? 100 : 80,
		end_time: Date.parse(reset), current_weekly_status: scale ? 2 : 1, current_weekly_remaining_percent: scale ? 0 : 65,
		weekly_end_time: Date.parse(weekReset),
	}] };
}

afterEach(() => vi.restoreAllMocks());

it("MiniMax 分区查询共享额度，Scale 只展示周窗口且耗尽时保留 0% 剩余", async () => {
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async url => Response.json(mPlan(url === cnUrl)));
	const snapshot = await new UsageService().load(usageContext({ minimax: credentials.minimax, "minimax-cn": credentials["minimax-cn"] }), false);
	expect(fetch).toHaveBeenCalledTimes(2);
	for (const [url, key] of [[globalUrl, "global-key"], [cnUrl, "cn-key"]]) {
		expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${key}` }) }));
	}
	expect(snapshot.providers).toMatchObject([
		{ id: "minimax", kind: "plan", windows: [{ label: "Session (5h)", resetsAt: reset }, { label: "Week", resetsAt: weekReset }] },
		{ id: "minimax-cn", kind: "plan", windows: [{ label: "Week", resetsAt: weekReset }] },
	]);
	const report = renderUsage(snapshot, 96).join("\n");
	expect(report).toMatch(/^MiniMax$/m);
	expect(report).toMatch(/^MiniMax CN$/m);
	expect(report).toMatch(/Session \(5h\) .* 80% remaining/);
	expect(report).toMatch(/Week .* 65% remaining/);
	expect(report).toMatch(/Week .* 0% remaining/);
});

it("OpenCode Go 将三个窗口的已用比例显示为剩余比例，并标明受限窗口", async () => {
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(goUsage));
	const snapshot = await new UsageService().load(usageContext({ "opencode-go": credentials["opencode-go"] }), false);
	expect(fetch).toHaveBeenCalledExactlyOnceWith(goUrl, expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer go-key" }) }));
	expect(snapshot.providers).toMatchObject([{ id: "opencode-go", kind: "plan", windows: [
		{ resetsAt: reset }, { resetsAt: weekReset }, { resetsAt: monthReset },
	] }]);
	const report = renderUsage(snapshot, 96).join("\n");
	expect(report).toMatch(/^OpenCode Go$/m);
	expect(report).toMatch(/Session \(5h\) .* 70% remaining/);
	expect(report).toMatch(/Week .* 0% remaining/);
	expect(report).toMatch(/Month .* 100% remaining/);
	expect(report).toContain("Rate-limited: Week");
});

it("MiniMax 业务鉴权失败和 Go 无订阅不泄露响应，也不影响另一站点", async () => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
		if (url === globalUrl) return Response.json({ base_resp: { status_code: 1004, status_msg: "private upstream message" } });
		if (url === goUrl) return new Response("private upstream message", { status: 403 });
		return Response.json(mPlan(false));
	});
	const snapshot = await new UsageService().load(usageContext(credentials), false);
	expect(snapshot.providers).toMatchObject([
		{ id: "minimax", kind: "error", error: { code: "auth" } }, { id: "minimax-cn", kind: "plan" },
		{ id: "opencode-go", kind: "error", error: { code: "http", httpStatus: 403 } },
	]);
	expect(JSON.stringify(snapshot)).not.toMatch(/private upstream|global-key|go-key|cn-key/);
});
