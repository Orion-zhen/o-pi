import { act, createElement } from "react";
import { button, click, named } from "../../forms/form-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";
import { describe, expect, it, vi } from "vitest";
import type { StorageEntry, StorageGroup } from "../../../../../src/protocol/storage.ts";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { StorageGroupView } from "../../../../../src/gui/frontend/features/storage/storage-group.tsx";

const renderRoot = useReactFixture();
const entry = (name: string, bytes: number, blocked: string | null = null): StorageEntry => ({
	id: crypto.randomUUID(), name, path: `/storage/${name}`, bytes, files: null, modified: 0, blocked,
});
const group = (entries: StorageEntry[], id: "sessions" | "desktop" = "sessions"): StorageGroup => ({
	id, title: id === "sessions" ? "会话历史" : "Desktop 缓存与日志", paths: ["/storage"], entries, error: null,
});
function render(groups: StorageGroup[], requestRemoval = vi.fn()) {
	return renderRoot(createElement(TooltipProvider, null, groups.map((group) => createElement(StorageGroupView, {
		key: group.id, group, disabled: false, requestRemoval,
	}))));
}
function section(title = "会话历史"): HTMLElement {
	const element = document.querySelector<HTMLElement>(`section[aria-label="${title}"]`);
	if (!element) throw new Error(`缺少分类：${title}`);
	return element;
}
const toggle = (container = section()) => click(container.querySelector<HTMLButtonElement>(".storage-group-heading"));
const names = (container = section()) => [...container.querySelectorAll(".storage-entry:not([aria-hidden=true]) strong")].map((element) => element.textContent);

describe("存储分类选择与排序", () => {
	it("分类显示总量，收起保留选择，刷新后清除选择并保留排序", async () => {
		const sessions = () => group([entry("乙", 20), entry("甲", 10)]);
		await render([sessions()]);
		expect(section().textContent).toContain("30 B · 2 项");
		await toggle();
		await click(button("选择 甲"));
		await click("文件大小：不排序");
		await click("文件大小：降序");
		await toggle();
		await toggle();
		expect(named("删除所选 (1)")?.disabled).toBe(false);
		await render([sessions()]);
		expect(named("删除所选")?.disabled).toBe(true);
		expect(names()).toEqual(["甲", "乙"]);
	});

	it("选择条目后分组半选，全选跳过不可删除条目，取消全选后不能删除", async () => {
		await render([group([entry("当前会话", 30, "正在使用"), entry("甲", 20), entry("乙", 10)])]);
		await toggle();
		const all = button("全选可删除的会话历史");
		expect(button("选择 当前会话")?.disabled).toBe(true);
		await click(button("选择 甲"));
		expect(all?.getAttribute("aria-checked")).toBe("mixed");
		await click(all);
		expect(named("删除所选 (2)")?.disabled).toBe(false);
		await click(all);
		expect(named("删除所选")?.disabled).toBe(true);
	});

	it("循环切换默认、降序、升序，同大小保持原序，各分类独立", async () => {
		const logs = [entry("缓存", 20), entry("当前日志", 100, "当前 GUI 诊断日志"), entry("归档日志", 20)];
		await render([group([entry("甲", 20), entry("乙", 10)]), group(logs, "desktop")]);
		const desktop = section("Desktop 缓存与日志");
		await toggle();
		await toggle(desktop);
		await click(named("文件大小：不排序", desktop));
		expect(names(desktop)).toEqual(["当前日志", "缓存", "归档日志"]);
		await click(named("文件大小：降序", desktop));
		expect(names(desktop)).toEqual(["缓存", "归档日志", "当前日志"]);
		expect(names()).toEqual(["甲", "乙"]);
		await click(named("文件大小：升序", desktop));
		expect(names(desktop)).toEqual(["缓存", "当前日志", "归档日志"]);
	});

	it("全选包含未滚动到的条目，滚动后单选并排序仍删除原条目", async () => {
		const entries = Array.from({ length: 32 }, (_, index) => entry(`文件${index}`, 32 - index));
		const requestRemoval = vi.fn();
		await render([group(entries)], requestRemoval);
		await toggle();
		expect(names()).not.toContain("文件30");
		const all = button("全选可删除的会话历史");
		await click(all);
		expect(named("删除所选 (32)")?.disabled).toBe(false);
		await click(all);
		const list = section().querySelector<HTMLUListElement>(".storage-entries");
		if (!list) throw new Error("缺少存储列表");
		Object.defineProperties(list, { scrollTop: { value: 400, writable: true }, scrollHeight: { value: 1000 }, clientHeight: { value: 600 } });
		await act(async () => { list.dispatchEvent(new window.Event("scroll")); });
		await click(button("选择 文件30"));
		await click("文件大小：不排序");
		await click("文件大小：降序");
		expect(button("选择 文件30")?.getAttribute("aria-checked")).toBe("true");
		await click("删除所选 (1)");
		expect(requestRemoval.mock.lastCall?.[0]).toEqual([entries[30]]);
	});
});
