import { app, clipboard, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions } from "electron";
import type { DesktopCommand } from "../../gui/shared/protocol/desktop.ts";
import { isRemoteLocation } from "../../harness/workspace/remote/connections/target.ts";

export function copyTextItem(text: string): MenuItemConstructorOptions {
	return { label: "复制", click: () => clipboard.writeText(text) };
}

function popup(window: BrowserWindow, items: MenuItemConstructorOptions[]) {
	Menu.buildFromTemplate(items).popup({ window });
}

export function showCopyMenu(window: BrowserWindow, text: string) {
	popup(window, [copyTextItem(text)]);
}

const copySelection: MenuItemConstructorOptions = { label: "复制", role: "copy" };

function showEditMenu(window: BrowserWindow, { misspelledWord, dictionarySuggestions, editFlags }: ContextMenuParams) {
	const items: MenuItemConstructorOptions[] = [];
	if (misspelledWord) {
		for (const word of dictionarySuggestions) items.push({ label: word, click: () => window.webContents.replaceMisspelling(word) });
		items.push({ label: "添加到词典", click: () => window.webContents.session.addWordToSpellCheckerDictionary(misspelledWord) }, { type: "separator" });
	}
	items.push({ role: "undo", enabled: editFlags.canUndo }, { role: "redo", enabled: editFlags.canRedo }, { type: "separator" },
		{ role: "cut", enabled: editFlags.canCut });
	if (editFlags.canCopy) items.push(copySelection);
	items.push({ role: "paste", enabled: editFlags.canPaste }, { role: "selectAll", enabled: editFlags.canSelectAll });
	popup(window, items);
}

export function installDesktopMenu(window: BrowserWindow, openWorkspace: (path?: string) => void) {
	window.webContents.on("context-menu", (_event, params) => {
		if (params.isEditable) return showEditMenu(window, params);
		if (params.selectionText) {
			if (params.editFlags.canCopy) popup(window, [copySelection]);
			return;
		}
		const { mediaType, hasImageContents, x, y, linkURL } = params;
		if (mediaType === "canvas" || mediaType === "image" && hasImageContents) {
			return popup(window, [{ label: "复制", click: () => window.webContents.copyImageAt(x, y) }]);
		}
		if (linkURL) showCopyMenu(window, linkURL);
	});
	let currentDirectory: string | undefined;
	const remember = (cwd: string) => {
		if (cwd === currentDirectory) return false;
		if (!isRemoteLocation(cwd)) app.addRecentDocument(cwd);
		currentDirectory = cwd;
		return true;
	};
	if (process.platform !== "darwin") {
		Menu.setApplicationMenu(null);
		return { select: remember };
	}
	let workspaces: string[] = [];
	const command = (value: DesktopCommand) => window.webContents.send("gui:command", value);
	const settings: MenuItemConstructorOptions = { label: "设置…", accelerator: "CmdOrCtrl+,", click: () => command("settings") };
	const update = () => {
		const recent: MenuItemConstructorOptions[] = workspaces.toSorted((a, b) => Number(b === currentDirectory) - Number(a === currentDirectory))
			.slice(0, 12).map((path) => ({
				label: path.replaceAll("&", "&&"), click: () => openWorkspace(path),
			}));
		Menu.setApplicationMenu(Menu.buildFromTemplate([
			{ label: app.name, submenu: [
				{ role: "about" }, { type: "separator" }, settings, { type: "separator" },
				{ role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" },
				{ role: "unhide" }, { type: "separator" }, { role: "quit" },
			] },
			{ label: "文件", submenu: [
				{ label: "新建会话", accelerator: "CmdOrCtrl+N", click: () => command("new") },
				{ label: "打开工作区…", accelerator: "CmdOrCtrl+O", click: () => openWorkspace() },
				{ label: "最近工作区", submenu: recent.length ? recent : [{ label: "无最近工作区", enabled: false }] },
				{ type: "separator" }, { role: "close" },
			] },
			{ label: "编辑", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" },
				{ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "selectAll" }] },
			{ label: "视图", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
				{ type: "separator" }, { role: "togglefullscreen" }] },
			{ role: "windowMenu", label: "窗口" },
		]));
	};
	update();
	return {
		workspaces(value: string[]) { workspaces = value; update(); },
		select(cwd: string) { if (remember(cwd)) update(); },
	};
}
