import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { projectToolOutput } from "../../../../../../src/harness/runtime/presentation/messages/tool-output.ts";
import { ToolActivity } from "../../../../../../src/gui/frontend/features/chat/tools/tool-activity.tsx";
import type { ToolActivity as Activity } from "../../../../../../src/harness/runtime/presentation/transcript/activity.ts";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";

const tool: Activity = {
	id: "code-1", name: "codemode", state: "running", args: { code: 'const files = await tools.find({query:"a.ts"}); text(await tools.read({path: files.matches[0].path}));' }, output: undefined,
	nestedCalls: { complete: false, calls: [
		{ id: "code-1/1", name: "find", arguments: { query: "a.ts" }, status: "ok", durationMs: 10 },
		{ id: "code-1/2", name: "read", arguments: { path: "a.ts" }, status: "unfinished" },
	] },
};
const mount = useChatFixture();
const render = (tool: Activity) => mount(createElement(ToolActivity, { tool }));

describe("codemode 执行结果", () => {
	it("运行中展示子调用进度；停止后保留已完成结果", async () => {
		await render(tool);
		const summaries = [...document.querySelectorAll(".nested-tool-call .activity-summary")].map((row) => row.textContent);
		expect(summaries[0]).toContain("10 ms");
		expect(summaries[1]).toContain("执行中");
		expect(summaries[1]).toContain("a.ts");
		await render({ ...tool, state: "stopped" });
		await clickButton(".codemode-activity .activity-summary");
		expect([...document.querySelectorAll(".nested-tool-call .activity-state")].map((state) => state.textContent)).toEqual(["10 ms完成", "已停止"]);
	});

	it("成功脚本默认收起，展开后可查看被脚本捕获的读取错误", async () => {
		const completed: Activity = { ...tool, state: "completed", args: { code: 'try { await tools.read({path:"missing.ts"}); } catch {}' }, nestedCalls: { complete: true, calls: [
			{ id: "code-1/1", name: "read", arguments: { path: "missing.ts" }, status: "error", error: "\x1b[31mFile not found\x1b[0m", durationMs: 8 },
		] } };
		await render(completed);
		expect(document.querySelector(".activity-summary")?.getAttribute("aria-expanded")).toBe("false");
		await clickButton(".activity-summary");
		expect(document.querySelector(".activity-summary")?.textContent).toContain("1 次失败");
		expect(document.querySelector('[role="alert"]')?.textContent).toBe("File not found");
	});

	it("旧会话缺少写入结果时提示原因，不从参数伪造 diff", async () => {
		await render({ ...tool, state: "completed", args: { code: 'await tools.write({path:"a.ts",content:"new"});' }, nestedCalls: { complete: true, calls: [
			{ id: "code-1/1", name: "write", status: "ok", arguments: { path: "a.ts", content: "new" } },
		] } });
		await clickButton(".activity-summary");
		await clickButton(".nested-tool-call .activity-summary");
		expect(document.querySelector(".nested-call-details")?.textContent).toContain("历史记录未保存变更结果");
		expect(document.querySelector(".diff-block")).toBeNull();
	});

	it("脚本失败时自动展开并显示错误摘要", async () => {
		await render({ ...tool, state: "failed", output: { preview: projectToolOutput("codemode", {
			content: [{ type: "text", text: "\u001b[31m\u001b[0m\n\n  读取失败\n后续详情" }],
		}, true) } });
		expect(document.querySelector(".activity-summary")?.getAttribute("aria-expanded")).toBe("true");
		expect(document.querySelector('[role="alert"]')?.textContent).toBe("  读取失败");
	});
});
