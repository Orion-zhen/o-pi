import { BrowserWindow, ipcRenderer } from "electron";
import { beforeAll, expect, it, vi } from "vitest";
import { BackendClient } from "../../src/desktop/backend/client.ts";
import { installDesktopIpc } from "../../src/desktop/bridge/ipc.ts";
import { desktopEntryUrl } from "../../src/desktop/bridge/protocol.ts";
import { DesktopDiagnostics } from "../../src/desktop/diagnostics/recorder.ts";
import { DesktopTaskStatus } from "../../src/desktop/native/task-status.ts";
import type { DesktopBridge } from "../../src/gui/shared/protocol/desktop.ts";

let desktop: DesktopBridge;
vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	const mainFrame = { get url() { return desktopEntryUrl; } };
	const handlers = new Map<string, (event: { senderFrame: typeof mainFrame }, ...args: unknown[]) => unknown>();
	return {
		app: { getVersion: () => "test" }, nativeTheme: new EventEmitter(),
		dialog: { showOpenDialog: async () => ({ filePaths: ["C:/workspace"] }) },
		BrowserWindow: class extends EventEmitter {
			webContents = Object.assign(new EventEmitter(), { mainFrame, ipc: { handle: handlers.set.bind(handlers), on: vi.fn() } });
		},
		contextBridge: { exposeInMainWorld: (_name: string, bridge: DesktopBridge) => { desktop = bridge; } },
		ipcRenderer: { invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
			const handler = handlers.get(channel);
			if (!handler) throw new Error(`No handler registered for '${channel}'`);
			return handler({ senderFrame: mainFrame }, ...args);
		}) },
	};
});

const client = vi.mockObject(BackendClient.prototype);
beforeAll(async () => {
	installDesktopIpc(new BrowserWindow(), client, new DesktopDiagnostics("", false), vi.mockObject(DesktopTaskStatus.prototype), vi.fn());
	await import("../../src/desktop/bridge/preload.ts");
});

it("操作失败作为 IPC 结果返回，桌面调用方只收到原始消息", async () => {
	client.request.mockRejectedValueOnce(new Error("会话不存在"));
	await expect(desktop.send({ action: "reload" }, null)).rejects.toMatchObject({ message: "会话不存在" });
	await expect(vi.mocked(ipcRenderer.invoke).mock.results.at(-1)?.value).resolves.toEqual({ ok: false, message: "会话不存在" });
});

it("桌面调用返回操作结果，IPC 自身的异常原样传播", async () => {
	await expect(desktop.chooseDirectory()).resolves.toBe("C:/workspace");
	const failure = new Error("No handler registered for 'gui:directory'");
	vi.mocked(ipcRenderer.invoke).mockRejectedValueOnce(failure);
	await expect(desktop.chooseDirectory()).rejects.toBe(failure);
});
