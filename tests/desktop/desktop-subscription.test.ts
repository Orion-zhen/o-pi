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

it("桌面空帧仍被确认，关闭连接后停止接收并通知后端", async () => {
	vi.stubGlobal("window", {});
	vi.stubGlobal("sessionStorage", { getItem: () => null });
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { queueMicrotask(() => callback(0)); return 1; });
	await import("../../src/desktop/bridge/preload.ts");
	const connection = connectGui(vi.fn(), vi.fn());
	const frame: GuiFrame = { kind: "frame", id: 5, events: [] };
	ipcRenderer.emit("gui:event", {}, frame, true);
	await Promise.resolve();
	expect(ipcRenderer.send).toHaveBeenCalledWith("gui:ack", 5, expect.any(Number));
	connection.close();
	expect(ipcRenderer.send).toHaveBeenCalledWith("gui:unsubscribe");
	vi.mocked(ipcRenderer.send).mockClear();
	ipcRenderer.emit("gui:event", {}, frame, true);
	await Promise.resolve();
	expect(ipcRenderer.send).not.toHaveBeenCalled();
});
