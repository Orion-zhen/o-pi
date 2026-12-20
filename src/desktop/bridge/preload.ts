import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { DesktopBridge, DesktopCommand } from "../../gui/shared/protocol/desktop.ts";
import type { GuiFrame } from "../../gui/shared/protocol/sync.ts";
import type { InvokeResult } from "./ipc.ts";

async function invoke<T>(name: string, ...args: unknown[]): Promise<T> {
	const result: InvokeResult<T> = await ipcRenderer.invoke(`gui:${name}`, ...args);
	if (!result.ok) throw new Error(result.message);
	return result.value;
}

const bridge: DesktopBridge = {
	reportDiagnostic: (value) => invoke("diagnostic", value),
	readStorage: () => invoke("storage"),
	clearStorage: (ids) => invoke("clearStorage", ids),
	setAppearance: (value) => invoke("appearance", value),
	send: (value, sessionId) => invoke("action", { value, sessionId }, Date.now()),
	query: (value, sessionId) => invoke("query", { value, sessionId }),
	acknowledge: (id) => ipcRenderer.send("gui:ack", id, Date.now()),
	subscribe(listener) {
		const handle = (_event: Electron.IpcRendererEvent, value: GuiFrame, traced: boolean) => {
			if (traced) ipcRenderer.send("gui:received", value.id, Date.now());
			listener(value);
		};
		ipcRenderer.on("gui:event", handle);
		ipcRenderer.send("gui:subscribe");
		return () => {
			ipcRenderer.removeListener("gui:event", handle);
			ipcRenderer.send("gui:unsubscribe");
		};
	},
	onCommand(listener) {
		const handle = (_event: Electron.IpcRendererEvent, value: DesktopCommand) => listener(value);
		ipcRenderer.on("gui:command", handle);
		return () => ipcRenderer.removeListener("gui:command", handle);
	},
	copyMenu: (text) => ipcRenderer.send("gui:copyMenu", text),
	fileMenu: (cwd, path) => invoke("fileMenu", cwd, path),
	startDrag: (cwd, path) => invoke("startDrag", cwd, path),
	prepareDrop: (cwd, files) => invoke("drop", cwd, files.map((file) => webUtils.getPathForFile(file))),
	markRead: (sessionId, completedAt) => ipcRenderer.send("gui:markRead", sessionId, completedAt),
	chooseDirectory: () => invoke("directory"),
	exportSession: (sessionId, format) => invoke("export", sessionId, format),
	openExternal: (url) => invoke("external", url),
	openFile: (cwd, path) => invoke("openFile", cwd, path),
};
contextBridge.exposeInMainWorld("opi", bridge);
