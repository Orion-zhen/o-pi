import { BrowserWindow, dialog, ipcRenderer, protocol } from "electron";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { useTempDir } from "../helpers/lifecycle.ts";
import { beforeAll, expect, it, vi } from "vitest";
import { BackendClient } from "../../src/desktop/backend/client.ts";
import { installDesktopIpc } from "../../src/desktop/bridge/ipc.ts";
import { desktopEntryUrl, installDesktopProtocol } from "../../src/desktop/bridge/protocol.ts";
import { DesktopDiagnostics } from "../../src/desktop/diagnostics/recorder.ts";
import { DesktopTaskStatus } from "../../src/desktop/native/task-status.ts";
import type { DesktopBridge } from "../../src/gui/shared/protocol/desktop.ts";

let desktop: DesktopBridge;
vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	const mainFrame = { get url() { return desktopEntryUrl; } };
	const handlers = new Map<string, (event: { senderFrame: typeof mainFrame }, ...args: unknown[]) => unknown>();
	return {
		app: { getVersion: () => "test", getPath: () => "Downloads" }, nativeTheme: new EventEmitter(),
		protocol: { handle: vi.fn() },
		dialog: { showSaveDialog: vi.fn(), showOpenDialog: async () => ({ filePaths: ["C:/workspace"] }) },
		BrowserWindow: class extends EventEmitter {
			webContents = Object.assign(new EventEmitter(), { mainFrame, ipc: { handle: handlers.set.bind(handlers), on: vi.fn() } });
		},
		contextBridge: { exposeInMainWorld: (_name: string, bridge: DesktopBridge) => { desktop = bridge; } },
		ipcRenderer: { invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
			const handler = handlers.get(channel);
			if (!handler) throw new Error(`No handler registered for '${channel}'`);
			try { return await handler({ senderFrame: mainFrame }, ...args); }
			catch (error) { throw new Error(`Error invoking remote method '${channel}': ${error}`); }
		}) },
	};
});

const client = vi.mockObject(BackendClient.prototype);
beforeAll(async () => {
	installDesktopIpc(new BrowserWindow(), client, new DesktopDiagnostics("", false), vi.mockObject(DesktopTaskStatus.prototype), vi.fn());
	await import("../../src/desktop/bridge/preload.ts");
});

const temp = useTempDir("opi-desktop-export-");
it("桌面文件协议先检查主机和请求方法，再向后端申请资源", async () => {
	const backend = vi.mockObject(BackendClient.prototype);
	installDesktopProtocol(temp.path, backend);
	const handle = vi.mocked(protocol.handle).mock.lastCall?.[1];
	if (!handle) throw new Error("未注册桌面协议");
	const url = "opi://app/api/file?token=test";
	expect((await handle(new Request("opi://other/api/file", { method: "POST" }))).status).toBe(403);
	expect((await handle(new Request("opi://app/api/file", { method: "POST" }))).status).toBe(405);
	expect((await handle(new Request(url, { method: "POST" }))).status).toBe(405);
	expect(backend.request).not.toHaveBeenCalled();
	backend.request.mockResolvedValueOnce({ remote: true, mime: "image/png", size: 12, version: "1" });
	const head = await handle(new Request(url, { method: "HEAD" }));
	expect(head.status).toBe(200);
	expect(head.headers.get("Content-Length")).toBe("12");
	expect(head.body).toBeNull();
	expect(backend.request).toHaveBeenCalledTimes(1);
});

it("导出查询绑定原会话，原生保存只向页面返回文件名", async () => {
	const filePath = path.join(temp.path, "保存.html");
	const file = { name: "source.html", content: "<title>原会话</title>", mimeType: "text/html" };
	client.request.mockResolvedValueOnce(file);
	vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath });
	await expect(desktop.exportSession("source", "html")).resolves.toBe("保存.html");
	expect(client.request).toHaveBeenCalledWith({ kind: "query", value: { sessionId: "source", value: { query: "export", format: "html" } } });
	expect(await readFile(filePath, "utf8")).toBe(file.content);
	client.request.mockResolvedValueOnce(file);
	vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true, filePath: "" });
	await expect(desktop.exportSession("source", "html")).resolves.toBeNull();
});

it("桌面调用方收到原始业务错误，不附加 IPC 错误前缀", async () => {
	client.request.mockRejectedValueOnce(new Error("会话不存在"));
	await expect(desktop.send({ action: "reload" }, "deleted-session")).rejects.toMatchObject({ message: "会话不存在" });
});

it("桌面调用返回操作结果，IPC 自身的异常原样传播", async () => {
	await expect(desktop.chooseDirectory()).resolves.toBe("C:/workspace");
	const failure = new Error("No handler registered for 'gui:directory'");
	vi.mocked(ipcRenderer.invoke).mockRejectedValueOnce(failure);
	await expect(desktop.chooseDirectory()).rejects.toBe(failure);
});
