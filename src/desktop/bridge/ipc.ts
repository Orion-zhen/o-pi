import { app, dialog, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { ClientQueryResults } from "../../protocol/queries.ts";
import type { BackendClient } from "../backend/client.ts";
import type { DesktopDiagnostics } from "../diagnostics/recorder.ts";
import type { DesktopTaskStatus } from "../native/task-status.ts";
import { installDesktopAppearance } from "../native/appearance.ts";
import { installDesktopFaults } from "../diagnostics/faults.ts";
import { chooseDirectory, desktopFile, openDesktopFile, prepareFileDrop, showFileMenu, startFileDrag } from "../native/file-integration.ts";
import { showCopyMenu } from "../native/menu.ts";
import { trackDesktopAttention } from "../native/notifications.ts";
import { desktopEntryUrl } from "./protocol.ts";
import { DesktopStorage } from "./storage.ts";

export type InvokeResult<T> = { ok: true; value: T } | { ok: false; message: string };

type Handler = (...args: unknown[]) => unknown;
const timestamp = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

export function installDesktopIpc(
	window: BrowserWindow,
	client: BackendClient,
	diagnostics: DesktopDiagnostics,
	taskStatus: DesktopTaskStatus,
	openExternal: (url: string) => Promise<void>,
): void {
	const contents = window.webContents;
	const fromPage = (fn: Handler) => (event: IpcMainInvokeEvent, ...args: unknown[]) => {
		if (event.senderFrame !== contents.mainFrame || event.senderFrame.url !== desktopEntryUrl) throw new Error("Untrusted renderer");
		return fn(...args);
	};
	const handle = (name: string, fn: Handler) => contents.ipc.handle(`gui:${name}`, fromPage(async (...args): Promise<InvokeResult<unknown>> => {
		try {
			return { ok: true, value: await fn(...args) };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}));
	const on = (name: string, fn: Handler) => contents.ipc.on(`gui:${name}`, fromPage(fn));
	const storage = new DesktopStorage(diagnostics);
	const reportOperation = (error: unknown) => client.send({ kind: "feedback", message: error instanceof Error ? error.message : String(error), tone: "error" });
	const reportAttention = trackDesktopAttention(window, (value) => client.send({ kind: "attention", value }));

	handle("storage", () => storage.read());
	handle("clearStorage", (ids) => storage.clear(ids));
	handle("diagnostic", installDesktopFaults(window, diagnostics));
	handle("appearance", installDesktopAppearance(window));
	on("markRead", (id, at) => taskStatus.markRead(id, at));
	on("copyMenu", (text) => {
		if (typeof text === "string" && text) showCopyMenu(window, text);
	});
	handle("fileMenu", async (cwd, name) => showFileMenu(window, await desktopFile(cwd, name), reportOperation));
	handle("startDrag", async (cwd, name) => startFileDrag(window, await desktopFile(cwd, name)));
	handle("drop", (cwd, files) => prepareFileDrop(window, cwd, files));
	handle("action", (value, at) => client.request({ kind: "action", value }, timestamp(at)));
	handle("query", (value) => client.request({ kind: "query", value }));
	on("subscribe", () => {
		diagnostics.reset();
		client.send({ kind: "subscribe" });
		reportAttention();
	});
	on("received", (id, receivedAt) => {
		const at = timestamp(receivedAt);
		if (typeof id !== "number" || !Number.isSafeInteger(id) || at === undefined) throw new Error("无效接收时间");
		diagnostics.received(id, at);
	});
	on("ack", (id, appliedAt) => {
		if (typeof id !== "number" || !Number.isSafeInteger(id)) throw new Error("无效确认序号");
		diagnostics.acknowledge(id, timestamp(appliedAt));
		client.send({ kind: "ack", id });
	});
	const disconnect = () => { diagnostics.reset(); client.send({ kind: "unsubscribe" }); };
	contents.on("render-process-gone", disconnect);
	on("unsubscribe", disconnect);
	handle("directory", () => chooseDirectory(window));
	handle("export", async (sessionId, format) => {
		const { name, content } = await client.request({ kind: "query", value: { sessionId, value: { query: "export", format } } }) as ClientQueryResults["export"];
		const result = await dialog.showSaveDialog({ defaultPath: path.join(app.getPath("downloads"), path.basename(name)) });
		if (result.canceled) return null;
		await writeFile(result.filePath, content, { mode: 0o600 });
		return path.basename(result.filePath);
	});
	handle("external", (url) => {
		if (typeof url !== "string") throw new Error("无效 URL");
		return openExternal(url);
	});
	handle("openFile", async (cwd, name) => openDesktopFile(await desktopFile(cwd, name)));
}
