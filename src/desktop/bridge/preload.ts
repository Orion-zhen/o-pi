import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { DesktopBridge, DesktopCommand } from "../../gui/shared/protocol/desktop.ts";
import type { GuiFrame } from "../../gui/shared/protocol/sync.ts";

const bridge: DesktopBridge = {
	reportDiagnostic: (value) => ipcRenderer.invoke("gui:diagnostic", value),
	readStorage: () => ipcRenderer.invoke("gui:storage"),
	clearStorage: (ids) => ipcRenderer.invoke("gui:clearStorage", ids),
	setAppearance: (value) => ipcRenderer.invoke("gui:appearance", value),
	send: (value, sessionId) => ipcRenderer.invoke("gui:action", { value, sessionId }, Date.now()),
	query: (value, sessionId) => ipcRenderer.invoke("gui:query", { value, sessionId }),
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
	fileMenu: (cwd, path) => ipcRenderer.invoke("gui:fileMenu", cwd, path),
	startDrag: (cwd, path) => ipcRenderer.invoke("gui:startDrag", cwd, path),
	prepareDrop: (cwd, files) => ipcRenderer.invoke("gui:drop", cwd, files.map((file) => webUtils.getPathForFile(file))),
	markRead: (sessionId, completedAt) => ipcRenderer.send("gui:markRead", sessionId, completedAt),
	chooseDirectory: () => ipcRenderer.invoke("gui:directory"),
	openExternal: (url) => ipcRenderer.invoke("gui:external", url),
	openFile: (cwd, path) => ipcRenderer.invoke("gui:openFile", cwd, path),
};
contextBridge.exposeInMainWorld("opi", bridge);
