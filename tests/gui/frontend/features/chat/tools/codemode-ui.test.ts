import { createElement } from "react";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { projectToolOutput } from "../../../../../../src/gui/shared/messages/tool-output.ts";
import { ToolActivity } from "../../../../../../src/gui/frontend/features/chat/tools/tool-activity.tsx";
import type { ToolActivity as Activity } from "../../../../../../src/gui/frontend/features/chat/tools/activity.ts";
import { renderWithMemory } from "../../../../helpers/render.ts";
import { DisclosureMemory } from "../../../../../../src/gui/frontend/ui/disclosure-memory.ts";

const tool: Activity = {
	id: "code-1", name: "codemode", state: "running", args: { code: 'const files = await tools.find({query:"a.ts"}); text(await tools.read({path: files.matches[0].path}));' }, output: undefined,
	nestedCalls: { complete: false, calls: [
		{ id: "code-1/1", name: "find", arguments: { query: "a.ts" }, status: "ok", durationMs: 10 },
		{ id: "code-1/2", name: "read", arguments: { path: "a.ts" }, status: "unfinished" },
	] },
};
function render(value: Activity, memory?: DisclosureMemory) {
	return parseHTML(renderWithMemory(createElement(ToolActivity, { tool: value }), memory)).document;
}

describe("codemode 执行结果", () => {
	it("运行中展示子调用进度；停止后保留已完成结果", () => {
		const running = render(tool);
		const summaries = [...running.querySelectorAll(".nested-tool-call .activity-summary")].map((row) => row.textContent);
		expect(summaries[0]).toContain("10 ms");
		expect(summaries[1]).toContain("执行中");
		expect(summaries[1]).toContain("a.ts");
		const memory = new DisclosureMemory();
		memory.set(`tool:${tool.id}`, true);
		const stopped = render({ ...tool, state: "stopped" }, memory);
		expect([...stopped.querySelectorAll(".nested-tool-call .activity-state")].map((state) => state.textContent)).toEqual(["10 ms完成", "已停止"]);
	});

	it("成功脚本默认收起，展开后可查看被脚本捕获的读取错误", () => {
		const completed: Activity = { ...tool, state: "completed", args: { code: 'try { await tools.read({path:"missing.ts"}); } catch {}' }, nestedCalls: { complete: true, calls: [
			{ id: "code-1/1", name: "read", arguments: { path: "missing.ts" }, status: "error", error: "\x1b[31mFile not found\x1b[0m", durationMs: 8 },
		] } };
		expect(render(completed).querySelector(".activity-summary")?.getAttribute("aria-expanded")).toBe("false");
		const memory = new DisclosureMemory();
		memory.set(`tool:${completed.id}`, true);
		const doc = render(completed, memory);
		expect(doc.querySelector(".activity-summary")?.textContent).toContain("1 次失败");
		expect(doc.querySelector('[role="alert"]')?.textContent).toBe("File not found");
	});

	it("旧会话缺少写入结果时提示原因，不从参数伪造 diff", () => {
		const memory = new DisclosureMemory();
		memory.set("tool:code-1", true);
		memory.set("nested:code-1/1", true);
		const doc = render({ ...tool, state: "completed", args: { code: 'await tools.write({path:"a.ts",content:"new"});' }, nestedCalls: { complete: true, calls: [
			{ id: "code-1/1", name: "write", status: "ok", arguments: { path: "a.ts", content: "new" } },
		] } }, memory);
		expect(doc.querySelector(".nested-call-details")?.textContent).toContain("历史记录未保存变更结果");
		expect(doc.querySelector(".diff-block")).toBeNull();
	});

	it("脚本失败时自动展开并显示错误摘要", () => {
		const doc = render({ ...tool, state: "failed", output: { preview: projectToolOutput("codemode", {
			content: [{ type: "text", text: "\u001b[31m\u001b[0m\n\n  读取失败\n后续详情" }],
		}) } });
		expect(doc.querySelector(".activity-summary")?.getAttribute("aria-expanded")).toBe("true");
		expect(doc.querySelector('[role="alert"]')?.textContent).toBe("  读取失败");
	});
});
