import { ipcRenderer } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { connectGui } from "../../src/gui/frontend/connection/connection.ts";
import type { GuiFrame } from "../../src/gui/shared/protocol/sync.ts";

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	return {
		contextBridge: { exposeInMainWorld: (key: string, value: unknown) => Object.defineProperty(window, key, { value }) },
		ipcRenderer: Object.assign(new EventEmitter(), { send: vi.fn() }),
	};
});
afterEach(() => vi.unstubAllGlobals());

it("桌面切换会话后确认状态帧，关闭连接时取消订阅", async () => {
	vi.stubGlobal("window", {});
	vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { queueMicrotask(() => callback(0)); return 1; });
	await import("../../src/desktop/bridge/preload.ts");
	const receive = vi.fn();
	const connection = connectGui(vi.fn(), receive);
	const frame: GuiFrame = { kind: "frame", id: 1, events: [{ type: "selected", session: { id: "current", cwd: "/work", path: "/work/current.jsonl" } }] };
	ipcRenderer.emit("gui:event", {}, frame, true);
	await Promise.resolve();
	expect(receive).toHaveBeenCalledExactlyOnceWith(frame.events[0]);
	expect(ipcRenderer.send).toHaveBeenCalledWith("gui:ack", frame.id, expect.any(Number));
	connection.close();
	expect(ipcRenderer.send).toHaveBeenCalledWith("gui:unsubscribe");
	expect(ipcRenderer.listenerCount("gui:event")).toBe(0);
});
