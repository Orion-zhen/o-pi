import { act, createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSessionActivity } from "../../../../../src/gui/frontend/features/sessions/use-session-activity.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const renderRoot = useReactFixture(() => { Reflect.deleteProperty(window, "opi"); vi.resetAllMocks(); });
const report = vi.fn();
const markRead = vi.fn();
const storage = { getItem: vi.fn<() => string | null>(), setItem: vi.fn() };
beforeEach(() => {
	vi.stubGlobal("sessionStorage", storage);
	Object.defineProperty(window, "opi", { configurable: true, value: { markRead } });
	storage.getItem.mockReturnValue(null);
});

let state: ReturnType<typeof useSessionActivity>;
function Activity({ completedAt }: { completedAt: number }) {
	state = useSessionActivity([
		{ sessionId: "task", cwd: "/work", path: "/work/task.jsonl", title: "任务", state: "idle", modified: new Date(completedAt).toISOString(), completedAt },
	], report);
	return null;
}
const render = (completedAt: number) => renderRoot(createElement(Activity, { completedAt }));
const read = (completedAt: number) => act(() => state.markRead("task", completedAt));

it("阅读后清除未读，重复阅读不写入，新结果再次标为未读", async () => {
	await render(100);
	expect(state.activity[0]?.unread).toBe(true);
	await read(100);
	await read(100);
	expect(state.activity[0]?.unread).toBe(false);
	expect(storage.setItem).toHaveBeenCalledExactlyOnceWith("opi.read", '{"task":100}');
	expect(markRead).toHaveBeenCalledExactlyOnceWith("task", 100);
	await render(200);
	expect(state.activity[0]?.unread).toBe(true);
	await read(200);
	expect(storage.setItem).toHaveBeenLastCalledWith("opi.read", '{"task":200}');
	expect(markRead).toHaveBeenLastCalledWith("task", 200);
});

it("恢复已有记录后无需重复阅读，删除会话只清除对应记录", async () => {
	storage.getItem.mockReturnValue('{"task":100,"other":50}');
	await render(100);
	expect(state.activity[0]?.unread).toBe(false);
	await read(100);
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(markRead).not.toHaveBeenCalled();
	await act(() => state.forget(new Set(["task"])));
	expect(storage.setItem).toHaveBeenCalledExactlyOnceWith("opi.read", '{"other":50}');
});

it("Web 无桌面桥接且已读记录损坏时仍可阅读并写入新记录", async () => {
	Reflect.deleteProperty(window, "opi");
	storage.getItem.mockReturnValue('{"task":');
	await render(100);
	expect(state.activity[0]?.unread).toBe(true);
	await read(100);
	expect(state.activity[0]?.unread).toBe(false);
	expect(storage.setItem).toHaveBeenCalledExactlyOnceWith("opi.read", '{"task":100}');
});

it("存储不可用时仍更新本地与原生已读状态，并报告写入错误", async () => {
	const denied = () => { throw new Error("storage disabled"); };
	storage.getItem.mockImplementation(denied);
	storage.setItem.mockImplementation(denied);
	await render(100);
	await read(100);
	expect(state.activity[0]?.unread).toBe(false);
	expect(markRead).toHaveBeenCalledExactlyOnceWith("task", 100);
	expect(report).toHaveBeenCalledExactlyOnceWith("已读记录保存失败: Error: storage disabled");
});
