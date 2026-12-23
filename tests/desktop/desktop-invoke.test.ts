import { BrowserWindow, dialog } from "electron";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { useTempDir } from "../helpers/lifecycle.ts";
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
		app: { getVersion: () => "test", getPath: () => "Downloads" }, nativeTheme: new EventEmitter(),
		dialog: { showSaveDialog: vi.fn() },
		BrowserWindow: class extends EventEmitter {
			webContents = Object.assign(new EventEmitter(), { mainFrame, ipc: { handle: handlers.set.bind(handlers), on: vi.fn() } });
		},
		contextBridge: { exposeInMainWorld: (_name: string, bridge: DesktopBridge) => { desktop = bridge; } },
		ipcRenderer: { async invoke(channel: string, ...args: unknown[]) {
			const handler = handlers.get(channel);
			if (!handler) throw new Error(`No handler registered for '${channel}'`);
			try { return await handler({ senderFrame: mainFrame }, ...args); }
			catch (error) { throw new Error(`Error invoking remote method '${channel}': ${error}`); }
		} },
	};
});

const client = vi.mockObject(BackendClient.prototype);
beforeAll(async () => {
	installDesktopIpc(new BrowserWindow(), client, new DesktopDiagnostics("", false), vi.mockObject(DesktopTaskStatus.prototype), vi.fn());
	await import("../../src/desktop/bridge/preload.ts");
});

const temp = useTempDir("opi-desktop-export-");

it("导出查询绑定原会话，原生保存只向页面返回文件名", async () => {
	const filePath = path.join(temp.path, "保存.html");
	const file = { name: "source.html", content: "<title>原会话</title>", mimeType: "text/html" };
	client.exportSession.mockResolvedValue(file);
	vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath });
	await expect(desktop.exportSession("source", "html")).resolves.toBe("保存.html");
	expect(client.exportSession).toHaveBeenCalledWith("source", "html");
	expect(await readFile(filePath, "utf8")).toBe(file.content);
	vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true, filePath: "" });
	await expect(desktop.exportSession("source", "html")).resolves.toBeNull();
});

it("桌面调用方收到原始业务错误，不附加 IPC 错误前缀", async () => {
	client.action.mockRejectedValueOnce(new Error("会话不存在"));
	await expect(desktop.send({ sessionId: "deleted-session", value: { action: "reload" } })).rejects.toMatchObject({ message: "会话不存在" });
});
