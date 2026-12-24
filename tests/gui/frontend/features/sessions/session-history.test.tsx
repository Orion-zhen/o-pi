import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { GlobalSend } from "../../../../../src/gui/frontend/connection/connection.ts";
import { SessionHistory, useSessionHistory } from "../../../../../src/gui/frontend/features/sessions/session-history.tsx";
import type { SessionReadState } from "../../../../../src/gui/frontend/features/sessions/use-session-activity.ts";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { click, requireButton as button } from "../../forms/form-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture();
const setError = vi.fn();
beforeEach(() => {
	setError.mockClear();
	vi.stubGlobal("CustomEvent", window.CustomEvent);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
});
const item = { path: "/sessions/one.jsonl", cwd: "/project", title: "原标题", modified: "2026-09-19T00:00:00.000Z" };
function History({ send, close, sessions, state, unread = false, connected = true }: {
	send: GlobalSend; close: () => void; sessions?: typeof item[]; state?: SessionReadState["state"] | undefined; unread?: boolean; connected?: boolean;
}) {
	const activity = state ? [{ ...item, sessionId: "one", state, completedAt: unread ? Date.parse(item.modified) : 0, unread }] : [];
	const { list } = useSessionHistory({ cwd: item.cwd, sessions, activity, selectedId: null, connected, historyRevision: 0,
		globalSend: send, globalQuery: async () => { throw new Error("未请求搜索"); }, setError });
	return <TooltipProvider><SessionHistory {...list} close={close} /></TooltipProvider>;
}
function history(send: GlobalSend, close: () => void, state?: SessionReadState["state"], unread = false) {
	const refreshOrSend: GlobalSend = action => action.action === "sessions" ? Promise.resolve() : send(action);
	const sessions = [item, { ...item, path: "/sessions/two.jsonl", cwd: "/other", title: "其他工作区" }];
	return render(<History send={refreshOrSend} close={close} sessions={sessions} state={state} unread={unread} />);
}
const rename = () => button("重命名会话 原标题");
const open = () => button(item.title);
const loading = () => [...document.querySelectorAll('[role="status"]')].some(element =>
	!element.closest('[aria-hidden="true"]') && element.textContent?.includes("正在读取历史会话"));
const menu = () => button(`会话操作 ${item.title}`);
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label);
async function requestTitle(modifier: "ctrlKey" | "metaKey") {
	const event = Object.assign(new window.Event("click", { bubbles: true }), { [modifier]: true });
	await act(async () => { rename().dispatchEvent(event); });
}

it("首次读取失败后停止加载并允许手动刷新，直到列表推送才显示空状态", async () => {
	const send = vi.fn<GlobalSend>().mockRejectedValueOnce(new Error("无法读取历史目录")).mockResolvedValue(undefined);
	const close = vi.fn();
	await render(<History send={send} close={close} connected={false} />);
	expect(send).not.toHaveBeenCalled();
	expect(loading()).toBe(false);
	await render(<History send={send} close={close} />);
	expect(setError).toHaveBeenCalledWith(expect.stringContaining("无法读取历史目录"));
	expect(loading()).toBe(false);
	expect(document.body.textContent).not.toContain("暂无历史会话");
	expect(button("刷新会话").disabled).toBe(false);
	await click(button("刷新会话"));
	expect(send).toHaveBeenLastCalledWith({ action: "sessions", force: true });
	expect(loading()).toBe(true);
	expect(document.body.textContent).not.toContain("暂无历史会话");
	await render(<History send={send} close={close} sessions={[]} />);
	expect(loading()).toBe(false);
	expect(document.body.textContent).toContain("暂无历史会话");
});

it("列表先于刷新结果推送，刷新失败后仍能打开会话", async () => {
	const refresh = Promise.withResolvers<void>();
	const send = vi.fn<GlobalSend>().mockReturnValueOnce(refresh.promise).mockResolvedValue(undefined);
	const close = vi.fn();
	await render(<History send={send} close={close} />);
	await render(<History send={send} close={close} sessions={[item]} />);
	expect(loading()).toBe(false);
	expect(button("刷新会话").disabled).toBe(true);
	expect(open().disabled).toBe(false);
	await act(async () => refresh.reject(new Error("刷新失败")));
	expect(setError).toHaveBeenCalledWith(expect.stringContaining("刷新失败"));
	expect(button("刷新会话").disabled).toBe(false);
	await click(open());
	expect(send).toHaveBeenLastCalledWith({ action: "openSession", path: item.path });
});

it("列表卸载后迟到的打开结果不再关闭后续界面", async () => {
	const result = Promise.withResolvers<void>();
	const close = vi.fn();
	await history(() => result.promise, close);
	await click(open());
	await render(null);
	await act(async () => result.resolve());
	expect(close).not.toHaveBeenCalled();
});

it("只列出当前工作区，打开失败后保留列表与错误，重试成功才关闭", async () => {
	const first = Promise.withResolvers<void>();
	const send = vi.fn<GlobalSend>().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
	const close = vi.fn();
	await history(send, close);
	expect(document.body.textContent).not.toContain("其他工作区");
	await click(open());
	expect(open().disabled).toBe(true);
	await act(async () => first.reject(new Error("会话文件无法读取")));
	expect(close).not.toHaveBeenCalled();
	expect(open().disabled).toBe(false);
	expect(document.querySelector('[role="alert"]')?.textContent).toBe("会话文件无法读取");
	await click(open());
	expect(close).toHaveBeenCalledOnce();
	expect(send).toHaveBeenLastCalledWith({ action: "openSession", path: item.path });
});

it("从行操作自动命名，不打开会话或增加列表 Tab 停靠点", async () => {
	const send = vi.fn<GlobalSend>().mockResolvedValue(undefined);
	await history(send, vi.fn());
	expect(open().getAttribute("tabindex")).toBe("0");
	expect(menu().getAttribute("tabindex")).toBe("-1");
	await click(menu());
	await click(menuItem("自动生成标题"));
	await act(async () => vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith({ action: "autoTitleSession", path: item.path })));
});

it("Shift+F10 与行按钮共用删除保护，二次确认才执行", async () => {
	const send = vi.fn<GlobalSend>().mockResolvedValue(undefined);
	await history(send, vi.fn());
	const shortcut = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "F10", shiftKey: true });
	await act(async () => { open().dispatchEvent(shortcut); });
	expect(shortcut.defaultPrevented).toBe(true);
	const remove = menuItem("删除会话");
	await click(remove);
	expect(remove?.textContent).toContain("确认删除会话");
	expect(send).not.toHaveBeenCalled();
	await click(remove);
	await act(async () => vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith({ action: "deleteSession", path: item.path })));
});

it("普通点击编辑名称，不请求自动命名", async () => {
	const send = vi.fn<GlobalSend>();
	await history(send, vi.fn());
	await click(rename());
	expect(document.querySelector<HTMLInputElement>('input[aria-label="会话名称"]')?.value).toBe(item.title);
	expect(send).not.toHaveBeenCalled();
});

it.each(["ctrlKey", "metaKey"] as const)("%s 点击自动命名，等待审批时允许打开会话处理确认", async (modifier) => {
	const reply = Promise.withResolvers<void>();
	const send = vi.fn<GlobalSend>().mockReturnValueOnce(reply.promise).mockResolvedValue(undefined);
	const close = vi.fn();
	await history(send, close);
	await requestTitle(modifier);
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "autoTitleSession", path: item.path });
	expect(rename().disabled).toBe(true);
	expect(open().disabled).toBe(true);
	await history(send, close, "waiting");
	expect(open().getAttribute("aria-description")).toBe("等待审批");
	expect(open().disabled).toBe(false);
	expect(rename().disabled).toBe(true);
	expect(menu().disabled).toBe(true);
	await click(open());
	expect(send).toHaveBeenLastCalledWith({ action: "openSession", id: "one" });
	expect(close).toHaveBeenCalledOnce();
	await act(async () => reply.resolve());
});

it("运行中与未读会话可打开，读完后才可删除", async () => {
	const remove = () => document.querySelector('[aria-label="删除会话 原标题"]');
	for (const state of ["running", "idle"] as const) {
		await history(vi.fn(), vi.fn(), state, state === "idle");
		expect(open().disabled).toBe(false);
		expect(open().getAttribute("aria-description")).toBe(state === "running" ? "运行中" : "有未读结果");
		expect(remove()).toBeNull();
		await click(menu());
		expect(menuItem("重命名")).toBeDefined();
		expect(menuItem("删除会话")).toBeUndefined();
		await click(menu());
	}
	await history(vi.fn(), vi.fn(), "idle");
	expect(remove()).not.toBeNull();
});
