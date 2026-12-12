import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Send } from "../../../../../../src/gui/frontend/connection/connection.ts";
import { ToolSelection } from "../../../../../../src/gui/frontend/features/chat/tools/tool-selection.tsx";
import { useReactFixture } from "../../../../helpers/react-fixture.ts";
import { sessionSnapshot } from "../../../../../helpers/snapshot-fixture.ts";

const render = useReactFixture();
beforeEach(() => {
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
});
const snapshot = { ...sessionSnapshot(), toolPreset: "vanilla" as const, toolDefaultsChanged: true };
function button(label: string): HTMLButtonElement {
	const element = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label);
	if (!element) throw new Error(`缺少按钮 ${label}`);
	return element;
}

it("禁用时不提交预设，点击已选预设不取消或重复提交", async () => {
	const send = vi.fn<Send>().mockResolvedValue(undefined);
	await render(<ToolSelection snapshot={snapshot} send={send} disabled />);
	expect(button("Offline").disabled).toBe(true);
	await act(async () => button("Offline").click());
	expect(send).not.toHaveBeenCalled();

	await render(<ToolSelection snapshot={snapshot} send={send} disabled={false} />);
	await act(async () => button("Vanilla").click());
	expect(button("Vanilla").getAttribute("aria-checked")).toBe("true");
	expect(send).not.toHaveBeenCalled();
});

it("按 MCP 服务展示统一或混合模式，单列共享资源", async () => {
	const base = { description: "", mcp: true, available: true, enabled: true, callable: true, exposure: "codemode" } as const;
	const tools: typeof snapshot.tools = [
		{ ...base, name: "mcp__docs__read", mcpServer: { name: "docs", tool: "read", exposure: "codemode" } },
		{ ...base, name: "mcp__docs__list", exposure: "direct", mcpServer: { name: "docs", tool: "list", exposure: "direct" } },
		{ ...base, name: "mcp__files__read", mcpServer: { name: "files", tool: "read", exposure: "codemode" } },
		{ ...base, name: "list_mcp_resources" },
	];
	await render(<ToolSelection snapshot={{ ...snapshot, tools }} send={vi.fn<Send>()} disabled={false} />);
	expect([...document.querySelectorAll(".mcp-tool-group-mode")].map((node) => node.textContent)).toEqual(["混合", "脚本与按需发现(codemode)"]);
	expect(document.querySelector(".mcp-shared-tools")?.textContent).toContain("list_mcp_resources");
});

it("受信任的 SSH 工作区显示项目保存入口", async () => {
	const send = vi.fn<Send>().mockResolvedValue(undefined);
	await render(<ToolSelection snapshot={{ ...snapshot, cwd: "ssh://dev/project" }} send={send} disabled={false} />);
	await act(async () => button("保存项目默认").click());
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "persistTools" });
});

it("未信任的 SSH 工作区可应用会话预设，但不显示保存默认入口", async () => {
	const send = vi.fn<Send>().mockResolvedValue(undefined);
	await render(<ToolSelection snapshot={{ ...snapshot, cwd: "ssh://dev/project", toolDefaultsChanged: null }} send={send} disabled={false} />);
	expect(document.querySelector('button[title^="保存为"]')).toBeNull();
	await act(async () => button("Offline").click());
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "toolPreset", preset: "offline" });
});

it.each([
	{ label: "Offline", action: { action: "toolPreset", preset: "offline" } as const, success: true },
	{ label: "保存默认", action: { action: "persistTools" } as const, success: false },
])("$label 请求期间禁止重复操作，结束后恢复", async ({ label, action, success }) => {
	const result = Promise.withResolvers<void>();
	const send = vi.fn<Send>(() => result.promise);
	await render(<ToolSelection snapshot={snapshot} send={send} disabled={false} />);
	await act(async () => button(label).click());
	expect(send).toHaveBeenCalledExactlyOnceWith(action);
	for (const name of ["Offline", "保存默认"]) expect(button(name).disabled).toBe(true);
	await act(async () => button("Offline").click());
	expect(send).toHaveBeenCalledTimes(1);

	await act(async () => { if (success) result.resolve(); else result.reject(new Error("无法保存工具")); });
	if (!success) expect(document.querySelector('[role="alert"]')?.textContent).toBe("无法保存工具");
	for (const name of ["Offline", "保存默认"]) expect(button(name).disabled).toBe(false);
});
