import { app, clipboard, dialog, Menu, shell, type BrowserWindow } from "electron";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { relativePathWithin } from "../../harness/workspace/filesystem/kernel/access-policy.ts";
import { localFilePath } from "../../harness/runtime/host/workspace/worktree.ts";
import type { DesktopDrop } from "../../gui/shared/protocol/desktop.ts";

export async function chooseDirectory(window: BrowserWindow): Promise<string | null> {
	const { filePaths } = await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
	return filePaths[0] ?? null;
}

export async function desktopFile(cwd: unknown, name: unknown): Promise<string> {
	if (typeof cwd !== "string" || !path.isAbsolute(cwd) || typeof name !== "string") throw new Error("无效文件路径");
	return localFilePath(cwd, name);
}

export async function openDesktopFile(file: string): Promise<void> {
	if (!(await stat(file)).isFile()) throw new Error("仅支持打开普通文件。");
	const error = await shell.openPath(file);
	if (error) throw new Error(error);
}

export async function showFileMenu(window: BrowserWindow, file: string, report: (error: unknown) => void): Promise<void> {
	const info = await stat(file);
	Menu.buildFromTemplate([
		{ label: process.platform === "darwin" ? "在 Finder 中显示" : "在文件管理器中显示", click: () => shell.showItemInFolder(file) },
		{ label: "使用默认应用打开", enabled: info.isFile(), click: () => { void openDesktopFile(file).catch(report); } },
		{ type: "separator" },
		{ label: "复制绝对路径", click: () => clipboard.writeText(file) },
	]).popup({ window });
}

export async function startFileDrag(window: BrowserWindow, file: string): Promise<void> {
	if (!(await stat(file)).isFile()) throw new Error("仅支持拖出普通文件。");
	const icon = await app.getFileIcon(file, { size: "normal" })
		.catch(() => path.join(app.getAppPath(), "icons", "linux", "32x32.png"));
	if (!window.isDestroyed()) window.webContents.startDrag({ file, icon });
}

/** 只分类用户拖入的文件和目录，不读取文件内容，也不扩展工作区权限。 */
export async function prepareFileDrop(window: BrowserWindow, cwd: unknown, values: unknown): Promise<DesktopDrop> {
	if (typeof cwd !== "string" || !path.isAbsolute(cwd) || !Array.isArray(values) || values.length > 256
		|| !values.every((value): value is string => typeof value === "string" && (value === "" || path.isAbsolute(value))))
		throw new Error("无效拖入文件");
	const root = await realpath(cwd);
	const directories = await Promise.all(values.map(async (file) => {
		if (!file) return null;
		const target = await realpath(file);
		const info = await stat(target);
		if (info.isFile()) return null;
		if (info.isDirectory()) return target;
		throw new Error("仅支持普通文件或文件夹。");
	}));
	const attachments: number[] = [];
	const references: string[] = [];
	for (const [index, directory] of directories.entries()) {
		if (directory === null) { attachments.push(index); continue; }
		const relative = relativePathWithin(root, directory, path);
		if (relative !== undefined) { references.push(relative); continue; }
		if (values.length !== 1) throw new Error("外部文件夹请单独拖入。");
		const { response } = await dialog.showMessageBox(window, {
			type: "question", message: "如何使用拖入的文件夹？", detail: directory,
			buttons: ["取消", "打开工作区", "插入目录引用"], defaultId: 0, cancelId: 0, noLink: true,
		});
		if (response === 1) return { kind: "workspace", path: directory };
		if (response !== 2) return { kind: "cancel" };
		references.push(directory);
	}
	return { kind: "insert", attachments, references };
}
