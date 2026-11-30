import { createElement } from "react";
import { projectToolOutput } from "../../../../../../src/gui/shared/messages/tool-output.ts";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import type { GuiSnapshot } from "../../../../../../src/gui/shared/protocol/state.ts";
import { ToolSelection } from "../../../../../../src/gui/frontend/features/chat/tools/tool-selection.tsx";
import { ToolActivity } from "../../../../../../src/gui/frontend/features/chat/tools/tool-activity.tsx";
import type { ToolActivity as Activity } from "../../../../../../src/gui/frontend/features/chat/tools/activity.ts";
import { renderWithMemory } from "../../../../helpers/render.ts";
import { DisclosureMemory } from "../../../../../../src/gui/frontend/ui/disclosure-memory.ts";

const tools: GuiSnapshot["tools"] = [
	{ name: "codemode", exposure: "model-only", description: "Script", enabled: true, available: true, callable: false },
	{ name: "skill", exposure: "model-only", description: "Load", enabled: true, available: true, callable: false },
	{ name: "read", exposure: "direct", description: "Read", enabled: true, available: true, callable: true },
	{ name: "bash", exposure: "direct", description: "Run", enabled: false, available: true, callable: false },
	{ name: "search", exposure: "deferred", description: "Search", enabled: false, available: true, callable: true },
];
const tool: Activity = {
	id: "code-1", name: "codemode", state: "running", args: { code: 'text(await tools.read({path:"a.ts"}));' }, output: undefined,
	nestedCalls: { complete: false, calls: [
		{ id: "code-1/1", name: "find", arguments: { query: "a.ts" }, status: "ok", durationMs: 10 },
		{ id: "code-1/2", name: "read", arguments: { path: "a.ts" }, status: "unfinished" },
	] },
};
const renderTool = (value: Activity, expanded?: boolean) => parseHTML(renderWithMemory(createElement(ToolActivity, { tool: value }),
	new DisclosureMemory(expanded === undefined ? [] : [[`tool:${value.id}`, expanded]]))).document;

describe("codemode 工具层级", () => {
	it.each([false, true])("搜索入口只在普通模式显示禁用的复选框：codemode=%s", (enabled) => {
		const doc = parseHTML(renderWithMemory(createElement(ToolSelection, {
			snapshot: { cwd: "/project", toolDefaultsChanged: false, toolPreset: null,
				tools: [
					...tools.map((tool) => tool.name === "codemode" ? { ...tool, available: true as const, enabled } : tool),
					{ name: "tool_search", exposure: "model-only", description: "Search", callable: false,
						...(enabled ? { enabled: false as const, available: false as const } : { enabled: true as const, available: true as const }) },
				],
				modelTools: enabled ? ["codemode", "skill"] : ["skill", "read", "tool_search"],
			},
			send: async () => {}, disabled: false,
		}))).document;
		const row = doc.querySelector('[data-tool-option="tool_search"]');
		if (enabled) expect(row).toBeNull();
		else {
			expect(row?.querySelector(".tool-description-text")?.textContent).toBe("Search");
			expect(row?.querySelector('[role="checkbox"]')?.hasAttribute("disabled")).toBe(true);
			expect(row?.querySelector(".tool-callable-state")?.textContent).toBe("自动");
		}
	});
	it("只有模型专用工具平级，自动可调用工具统一显示禁用态勾选框", () => {
		const doc = parseHTML(renderWithMemory(createElement(ToolSelection, {
			snapshot: { cwd: "/project", toolDefaultsChanged: false, toolPreset: null, tools, modelTools: ["codemode", "skill"] }, send: async () => {}, disabled: false,
		}))).document;
		expect([...doc.querySelectorAll(".tool-selection-children [data-tool-option]")].map((row) => row.getAttribute("data-tool-option")))
			.toEqual(["read", "bash", "search"]);
		expect(doc.querySelector('.tool-selection > [data-tool-option="skill"]')).not.toBeNull();
		const automatic = doc.querySelector('[data-tool-option="search"] [role="checkbox"]');
		expect(automatic?.getAttribute("aria-checked")).toBe("true");
		expect(automatic?.hasAttribute("disabled")).toBe(true);
		expect(doc.querySelector('[data-tool-option="search"] .tool-callable-state')?.textContent).toBe("自动");
		expect(doc.querySelector('[aria-label="bash"]')?.getAttribute("aria-checked")).toBe("false");
	});

	it("MCP 脚本工具和延迟工具始终提供会话可见性开关", () => {
		const mcp: GuiSnapshot["tools"] = [
			{ name: "mcp__demo__on", description: "Probe", exposure: "codemode", mcp: true, available: true, enabled: true, callable: true },
			{ name: "mcp__demo__off", description: "Probe", exposure: "deferred", mcp: true, available: true, enabled: false, callable: false },
		];
		const doc = parseHTML(renderWithMemory(createElement(ToolSelection, {
			snapshot: { cwd: "/project", toolDefaultsChanged: false, toolPreset: null, tools: [...tools, ...mcp], modelTools: ["codemode", "skill"] }, send: async () => {}, disabled: false,
		}))).document;
		expect(doc.querySelector('[aria-label="mcp__demo__on"]')?.getAttribute("aria-checked")).toBe("true");
		expect(doc.querySelector('[aria-label="mcp__demo__off"]')?.getAttribute("aria-checked")).toBe("false");
	});

	it.each([false, true])("MCP 总开关不取决于单工具选择，资源开关单列：服务开启=%s", (available) => {
		const mcp: GuiSnapshot["tools"] = [
			{ name: "mcp__demo__probe", description: "Probe", exposure: "codemode", mcp: true, available, enabled: false, callable: false,
				mcpServer: { name: "demo", tool: "probe", exposure: "codemode" } },
			{ name: "read_mcp_resource", description: "Read resource", exposure: "codemode", mcp: true, available: true, enabled: true, callable: true },
		];
		const doc = parseHTML(renderWithMemory(createElement(ToolSelection, {
			snapshot: { cwd: "/project", toolDefaultsChanged: false, toolPreset: null, tools: [...tools, ...mcp], modelTools: ["codemode"] }, send: async () => {}, disabled: false,
		}))).document;
		const row = doc.querySelector(".mcp-tool-group-row");
		expect(row?.querySelector('[aria-label="demo 服务工具"]')?.getAttribute("aria-checked")).toBe(String(available));
		expect(row?.querySelector('[aria-label="展开 demo"]')?.getAttribute("aria-expanded")).toBe("false");
		expect(row?.textContent).toContain(available ? "0/1 已启用" : "本会话已关闭");
		expect(doc.querySelector('.mcp-shared-tools [aria-label="read_mcp_resource"]')?.getAttribute("aria-checked")).toBe("true");
	});

	it("关闭模式恢复平级选择，保留普通工具的勾选", () => {
		const doc = parseHTML(renderWithMemory(createElement(ToolSelection, {
			snapshot: { cwd: "/project", toolDefaultsChanged: false, toolPreset: null, tools: tools.map((item) => item.name === "codemode" ? { ...item, enabled: false as const } : item), modelTools: ["skill", "read"] },
			send: async () => {}, disabled: false,
		}))).document;
		expect(doc.querySelector(".tool-selection-children")).toBeNull();
		expect(doc.querySelector('.tool-selection > [data-tool-option="read"]')).not.toBeNull();
		expect(doc.querySelector('[aria-label="read"]')?.getAttribute("aria-checked")).toBe("true");
		expect(doc.querySelector('[aria-label="bash"]')?.getAttribute("aria-checked")).toBe("false");
	});
});

describe("codemode 执行容器", () => {
	it.each(["edit", "write"])("%s 子调用复用普通工具的 diff，不把参数当作执行结果", (name) => {
		const value: Activity = { ...tool, state: "completed", nestedCalls: { complete: true, calls: [{
			id: "code-1/1", name, status: "ok", arguments: { path: "a.ts" },
			output: { kind: "inline", value: projectToolOutput(name, { content: [], details: { diff: "-1 old\n+1 new" } }) },
		}] } };
		const doc = parseHTML(renderWithMemory(createElement(ToolActivity, { tool: value }),
			new DisclosureMemory([["tool:code-1", true], ["nested:code-1/1", true]]))).document;
		expect(doc.querySelector(".nested-call-details .diff-block")?.textContent).toContain("+1 new");
		expect(doc.querySelector(".nested-call-details .tool-raw")).not.toBeNull();
	});

	it("旧会话没有实际 diff 时明确提示，不伪造变更结果", () => {
		const value: Activity = { ...tool, state: "completed", nestedCalls: { complete: true, calls: [{
			id: "code-1/1", name: "write", status: "ok", arguments: { path: "a.ts", content: "new" },
		}] } };
		const doc = parseHTML(renderWithMemory(createElement(ToolActivity, { tool: value }),
			new DisclosureMemory([["tool:code-1", true], ["nested:code-1/1", true]]))).document;
		expect(doc.querySelector(".diff-block")).toBeNull();
	});

	it("父脚本和已完成子调用的耗时在折叠摘要中可见", () => {
		const doc = renderTool({ ...tool, durationMs: 20 });
		expect(doc.querySelector(".codemode-activity > [data-slot=collapsible] > .activity-summary")?.textContent).toContain("20 ms");
		expect(doc.querySelector('[data-nested-tool-call-id="code-1/1"] .activity-summary')?.textContent).toContain("10 ms");
		expect(doc.querySelector('[data-nested-tool-call-id="code-1/2"] .activity-summary')?.textContent).not.toContain(" ms");
	});

	it("运行时展开，子调用复用工具摘要，脚本默认不展开", () => {
		const doc = renderTool({ ...tool, output: { kind: "inline", value: projectToolOutput("codemode", { content: "Script running" }) } });
		expect(doc.querySelector(".codemode-output")).toBeNull();
		expect(doc.querySelector('.codemode-activity > [data-slot="collapsible"]')?.getAttribute("data-state")).toBe("open");
		expect(doc.querySelectorAll("[data-tool-call-id]")).toHaveLength(1);
		expect([...doc.querySelectorAll("[data-nested-tool-call-id]")].map((row) => row.getAttribute("data-state"))).toEqual(["completed", "running"]);
		expect(doc.querySelector('[data-nested-tool-call-id="code-1/2"] .activity-target')?.textContent).toBe("a.ts");
		expect(doc.querySelector(".tool-parameters")?.getAttribute("data-state")).toBe("closed");
		expect(doc.querySelector(".tool-note")).toBeNull();
	});

	it("成功后收起，手动展开优先，父成功不掩盖已捕获的子失败", () => {
		const completed: Activity = { ...tool, state: "completed", nestedCalls: { complete: true, calls: [
			{ id: "code-1/1", name: "read", arguments: { path: "missing.ts" }, status: "error", error: "\x1b[31mFile not found\x1b[0m", durationMs: 8 },
		] }, output: { kind: "inline", value: projectToolOutput("codemode", { content: "processed" }) } };
		expect(renderTool(completed).querySelector('.codemode-activity > [data-slot="collapsible"]')?.getAttribute("data-state")).toBe("closed");
		const doc = renderTool(completed, true);
		expect(doc.querySelector(".codemode-activity")?.getAttribute("data-state")).toBe("completed");
		expect(doc.querySelector("[data-nested-tool-call-id] .activity-state")?.getAttribute("data-state")).toBe("failed");
		expect(doc.querySelector('[role="alert"]')?.textContent).toBe("File not found");
		expect(doc.querySelector("[data-nested-tool-call-id] .activity-summary")?.textContent).toContain("8 ms");
		expect(doc.querySelector("[data-nested-tool-call-id] .tool-parameters")?.getAttribute("data-state")).toBe("closed");
		expect(doc.querySelector(".tool-note")).toBeNull();
	});

	it("运行中的脚本从子调用输出展示错误摘要和耗时", () => {
		const value: Activity = { ...tool, nestedCalls: { complete: false, calls: [
			{ id: "code-1/1", name: "read", status: "error", durationMs: 8,
				output: { kind: "inline", value: projectToolOutput("read", { content: [{ type: "text", text: "原始错误" }], details: { error: { message: "\x1b[31m读取失败\x1b[0m" } } }) },
			},
		] } };
		const doc = renderTool(value, true);
		expect(doc.querySelector('[data-nested-tool-call-id="code-1/1"]')?.getAttribute("data-state")).toBe("failed");
		expect(doc.querySelector('[role="alert"]')?.textContent).toBe("读取失败");
		expect(doc.querySelector('[data-nested-tool-call-id="code-1/1"] .activity-summary')?.textContent).toContain("8 ms");
	});

	it("纯文本错误先去除终端控制符，再选取首个非空行", () => {
		const value: Activity = { ...tool, state: "failed", output: { kind: "inline", value: projectToolOutput("codemode", {
			content: [{ type: "text", text: "\u001b[31m\u001b[0m\n\n  真实错误\n后续详情" }],
		}) } };
		expect(renderTool(value).querySelector('[role="alert"]')?.textContent).toBe("  真实错误");
	});

	it("停止后保留已完成子调用，在途子调用标为停止", () => {
		const doc = renderTool({ ...tool, state: "stopped" }, true);
		expect([...doc.querySelectorAll("[data-nested-tool-call-id]")].map((row) => row.getAttribute("data-state"))).toEqual(["completed", "stopped"]);
	});

	it("失败自动展开，缺失参数和未完成记录不伪装成成功", () => {
		const failed: Activity = { ...tool, state: "failed", nestedCalls: { complete: false, calls: [
			{ id: "code-1/1", name: "bash", argumentsBytes: 100000, status: "error", error: "Blocked" },
			{ id: "code-1/2", name: "read", arguments: { path: "a.ts" }, status: "unfinished" },
		] } };
		const doc = renderTool(failed);
		expect(doc.querySelector('.codemode-activity > [data-slot="collapsible"]')?.getAttribute("data-state")).toBe("open");
		expect(renderTool(failed, false).querySelector('.codemode-activity > [data-slot="collapsible"]')?.getAttribute("data-state")).toBe("closed");
	});
});
