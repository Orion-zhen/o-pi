import { stripTerminalSequences, type Component } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { ToolSelectionItem } from "../../../../src/harness/tool-defaults/types.ts";
import { openToolSelector } from "../../../../src/tui/views/tool-defaults/tool-selector.ts";
import { dialogUi } from "../../../helpers/tui-dialog.ts";

const read = { name: "read", description: "Read files", exposure: "direct", enabled: true, available: true } as const;
const bash = { name: "bash", description: "Run commands", exposure: "direct", enabled: false, available: true } as const;
const panel = (dialog: Component) => dialog.render(100).map(stripTerminalSequences).join("\n");

describe("/tools", () => {
	it("搜索并切换工具后退出，只修改当前会话", async () => {
		const tools = [read, bash];
		const onChange = vi.fn((_name: string, enabled: boolean) => [read, { ...bash, enabled }]);
		const onPersist = vi.fn(async () => true);
		await openToolSelector(dialogUi(dialog => {
			for (const key of "bash") dialog.handleInput?.(key);
			expect(panel(dialog)).not.toContain("Read files");
			dialog.handleInput?.("\r");
			expect(panel(dialog)).toContain("2/2 enabled · (unsaved)");
			dialog.handleInput?.("\x1b");
		}), { tools, onChange, onPersist });
		expect(onChange).toHaveBeenCalledExactlyOnceWith("bash", true);
		expect(onPersist).not.toHaveBeenCalled();
	});

	it("长列表搜索无匹配时可清除搜索，再导航到末项切换", async () => {
		const tools = Array.from({ length: 20 }, (_, i) => ({ ...read, name: `mcp_docs_${i}` }));
		const onChange = vi.fn((name: string, enabled: boolean) => tools.map(tool => tool.name === name ? { ...tool, enabled } : tool));
		await openToolSelector(dialogUi(dialog => {
			dialog.handleInput?.("z");
			expect(panel(dialog)).toContain("No matching tools");
			dialog.handleInput?.("\x03");
			dialog.handleInput?.("\x1b[A");
			expect(panel(dialog)).toContain("mcp_docs_19");
			dialog.handleInput?.("\r");
			dialog.handleInput?.("\x1b");
		}), { tools, onChange });
		expect(onChange).toHaveBeenCalledExactlyOnceWith("mcp_docs_19", false);
	});

	it("最后一个延迟工具被启用后更新自动搜索入口，不允许手动切换不可用项", async () => {
		const deferred = { ...bash, name: "webfetch", exposure: "deferred" } as const;
		const search = { ...read, name: "tool_search", exposure: "model-only" } as const;
		const unavailable = { ...read, name: "subagent", available: false, enabled: false } as const;
		const onChange = vi.fn((): ToolSelectionItem[] => [{ ...deferred, enabled: true }, { ...search, enabled: false, available: false }, unavailable]);
		await openToolSelector(dialogUi(dialog => {
			dialog.handleInput?.("\x1b[B");
			dialog.handleInput?.("\r");
			dialog.handleInput?.("\x1b[A");
			dialog.handleInput?.("\r");
			expect(panel(dialog)).toContain("Automatic discovery (unavailable)");
			dialog.handleInput?.("\x1b[A");
			dialog.handleInput?.("\r");
			dialog.handleInput?.("\x1b");
		}), { tools: [deferred, search, unavailable], onChange });
		expect(onChange).toHaveBeenCalledExactlyOnceWith("webfetch", true);
	});

	it("保存时继续修改不会被标成已保存，再按 Ctrl+S 保存最新选择", async () => {
		const first = Promise.withResolvers<boolean>();
		const onPersist = vi.fn(async () => true).mockReturnValueOnce(first.promise);
		await openToolSelector(dialogUi(async dialog => {
			dialog.handleInput?.("\r");
			dialog.handleInput?.("\x13");
			dialog.handleInput?.("\x13");
			expect(onPersist).toHaveBeenCalledOnce();
			dialog.handleInput?.("\r");
			expect(panel(dialog)).toContain("saving…");
			first.resolve(true);
			await vi.waitFor(() => expect(panel(dialog)).toContain("1/1 enabled · (unsaved)"));
			dialog.handleInput?.("\x13");
			await vi.waitFor(() => expect(panel(dialog)).not.toMatch(/saving…|unsaved/u));
			dialog.handleInput?.("\x1b");
		}), { tools: [read], onChange: (_name, enabled) => [{ ...read, enabled }], onPersist });
		expect(onPersist).toHaveBeenCalledTimes(2);
	});

	it("保存失败保留未保存状态并允许重试", async () => {
		const onPersist = vi.fn(async () => true).mockResolvedValueOnce(false);
		await openToolSelector(dialogUi(async dialog => {
			dialog.handleInput?.("\r");
			dialog.handleInput?.("\x13");
			await vi.waitFor(() => expect(panel(dialog)).toContain("(unsaved)"));
			dialog.handleInput?.("\x13");
			await vi.waitFor(() => expect(panel(dialog)).not.toMatch(/saving…|unsaved/u));
			dialog.handleInput?.("\x1b");
		}), { tools: [read], onChange: (_name, enabled) => [{ ...read, enabled }], onPersist });
		expect(onPersist).toHaveBeenCalledTimes(2);
	});

	it("没有默认配置写入权限时仍可切换工具，但不提示保存", async () => {
		await openToolSelector(dialogUi(dialog => {
			dialog.handleInput?.("\r");
			expect(panel(dialog)).toContain("0/1 enabled");
			expect(panel(dialog)).not.toMatch(/Ctrl\+S|unsaved/u);
			dialog.handleInput?.("\x1b");
		}), { tools: [read], onChange: (_name, enabled) => [{ ...read, enabled }] });
	});
});
