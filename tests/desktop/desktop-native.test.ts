import { mkdir, writeFile, symlink, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, clipboard, dialog, Menu, powerMonitor, powerSaveBlocker, session, shell } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopFile, prepareFileDrop, showFileMenu, startFileDrag } from "../../src/desktop/native/file-integration.ts";
import { installDesktopMenu } from "../../src/desktop/native/menu.ts";
import { DesktopTaskStatus } from "../../src/desktop/native/task-status.ts";
import { installDesktopPower } from "../../src/desktop/app/power.ts";
import type { DesktopActivity } from "../../src/desktop/backend/contract.ts";
import { useTempDir } from "../helpers/lifecycle.ts";

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	const image = {};
	return {
		app: { name: "opi-desktop", getAppPath: () => path.resolve("assets"), dock: { setBadge: vi.fn() }, setBadgeCount: vi.fn(), addRecentDocument: vi.fn(), getFileIcon: vi.fn(async () => image) },
		nativeImage: { createFromPath: vi.fn(() => image) },
		clipboard: { writeText: vi.fn() },
		dialog: { showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })) },
		shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
		Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })), setApplicationMenu: vi.fn() },
		powerMonitor: new EventEmitter(),
		powerSaveBlocker: { start: vi.fn(() => 5), stop: vi.fn() },
		session: { defaultSession: { forceReloadProxyConfig: vi.fn(async () => {}) } },
		BrowserWindow: class {
			webContents = Object.assign(new EventEmitter(), { startDrag: vi.fn(), send: vi.fn(), copyImageAt: vi.fn(), replaceMisspelling: vi.fn(),
				session: { addWordToSpellCheckerDictionary: vi.fn() } });
			setOverlayIcon = vi.fn(); isDestroyed() { return false; }
		},
	};
});
const originalPlatform = process.platform;
beforeEach(() => vi.clearAllMocks());
afterEach(() => { Object.defineProperty(process, "platform", { value: originalPlatform }); });
const temp = useTempDir("opi-native-");

async function files() {
	const root = path.join(temp.path, "workspace");
	await mkdir(root, { recursive: true });
	await writeFile(path.join(root, "你好 world.txt"), "hello");
	const external = path.join(temp.path, "outside.txt");
	await writeFile(external, "outside");
	return { root: await realpath(root), external: await realpath(external) };
}

function menuItems(label?: string, template = vi.mocked(Menu.buildFromTemplate).mock.lastCall?.[0]) {
	const items = label ? template?.find((item) => item.label === label)?.submenu : template;
	if (!Array.isArray(items)) throw new Error(`菜单不存在: ${label}`);
	return items;
}
function click(label: string, items = menuItems()) {
	const item = items.find((item) => item.label === label);
	if (!item || typeof item.click !== "function") throw new Error(`菜单项不存在: ${label}`);
	Reflect.apply(item.click, undefined, []);
}

describe("原生文件流转", () => {
	it("工作区内外文件均作为附件，工作区目录仍作为引用", async () => {
		const { root, external } = await files();
		expect(await prepareFileDrop(new BrowserWindow(), root, [path.join(root, "你好 world.txt"), root, external, ""])).toEqual({
			kind: "insert", attachments: [0, 2, 3], references: ["."],
		});
	});
	it("本机可打开工作区外的文件及符号链接，拖入外部目录仍需选择", async () => {
		const { root, external } = await files();
		const window = new BrowserWindow();
		await symlink(external, path.join(root, "outside-link"));
		expect(await prepareFileDrop(window, root, [path.join(root, "outside-link")])).toEqual({ kind: "insert", attachments: [0], references: [] });
		for (const name of [external, "outside-link"]) expect(await desktopFile(root, name)).toBe(external);
		const directory = await realpath(temp.path);
		expect(await prepareFileDrop(window, root, [directory])).toEqual({ kind: "cancel" });
		vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 1, checkboxChecked: false });
		expect(await prepareFileDrop(window, root, [directory])).toEqual({ kind: "workspace", path: directory });
		vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 2, checkboxChecked: false });
		expect(await prepareFileDrop(window, root, [directory])).toEqual({ kind: "insert", attachments: [], references: [directory] });
		await expect(prepareFileDrop(window, root, [temp.path, external])).rejects.toThrow("单独拖入");
		expect(dialog.showMessageBox).toHaveBeenCalledTimes(3);
	});
	it("无关联类型取不到图标时，使用随包图标拖出原文件", async () => {
		const file = path.join(temp.path, "example.opi-unknown");
		await writeFile(file, "hello");
		const window = new BrowserWindow();
		vi.mocked(app.getFileIcon).mockRejectedValueOnce(new Error("No file icon"));
		await startFileDrag(window, file);
		expect(window.webContents.startDrag).toHaveBeenCalledWith({ file, icon: path.join(app.getAppPath(), "icons", "linux", "32x32.png") });
	});
	it("文件菜单调用系统打开、定位和复制，拖出使用原文件", async () => {
		const { root } = await files();
		const file = await desktopFile(root, "你好 world.txt");
		const window = new BrowserWindow();
		const report = vi.fn();
		await showFileMenu(window, file, report);
		click("复制");
		expect(clipboard.writeText).toHaveBeenCalledWith(file);
		click(process.platform === "darwin" ? "在 Finder 中显示" : "在文件管理器中显示");
		expect(shell.showItemInFolder).toHaveBeenCalledWith(file);
		click("使用默认应用打开");
		await vi.waitFor(() => expect(shell.openPath).toHaveBeenCalledWith(file));
		await startFileDrag(window, file);
		expect(window.webContents.startDrag).toHaveBeenCalledWith({ file, icon: expect.anything() });
		vi.mocked(shell.openPath).mockResolvedValueOnce("no associated application");
		click("使用默认应用打开");
		await vi.waitFor(() => expect(report).toHaveBeenCalledWith(new Error("no associated application")));
	});
});

function activity(id: string, state: DesktopActivity["state"], completedAt = 0): DesktopActivity {
	return { sessionId: id, state, completedAt };
}
function expectBadge(count: number, window: BrowserWindow) {
	if (process.platform === "darwin") expect(app.dock?.setBadge).toHaveBeenLastCalledWith(count ? String(count) : "");
	else if (process.platform === "win32") expect(window.setOverlayIcon).toHaveBeenLastCalledWith(count ? expect.anything() : null, count ? `${count} 个会话待处理或未读` : "");
	else expect(app.setBadgeCount).toHaveBeenLastCalledWith(count);
}

describe("任务状态与电源", () => {
	it.each(["darwin", "win32", "linux"])("%s 任务结束产生未读徽标，阅读清除结果但不清除待处理审批", (platform) => {
		Object.defineProperty(process, "platform", { value: platform });
		const window = new BrowserWindow();
		const status = new DesktopTaskStatus(window, fileURLToPath(new URL("../../assets/icons/attention.png", import.meta.url)));
		expect(status.update([activity("a", "running"), activity("b", "waiting")])).toBe(true);
		expectBadge(1, window);
		expect(status.update([activity("a", "idle", 100), activity("b", "waiting", 80)])).toBe(false);
		expectBadge(2, window);
		status.markRead("b", 80);
		expectBadge(2, window);
		status.markRead("a", 100);
		expectBadge(1, window);
		status.update([activity("a", "idle", 100), activity("b", "idle", 80)]);
		expectBadge(0, window);
		status.update([activity("a", "idle", 200)]);
		expectBadge(1, window);
		status.clear();
		expectBadge(0, window);
	});
	it("防睡眠默认关闭，运行时单次持有，等待、禁用和退出立即释放", () => {
		const power = installDesktopPower(vi.fn(), vi.fn());
		try {
			power.activity(true);
			expect(powerSaveBlocker.start).not.toHaveBeenCalled();
			power.configure(true);
			power.activity(true);
			expect(powerSaveBlocker.start).toHaveBeenCalledExactlyOnceWith("prevent-app-suspension");
			power.activity(false);
			expect(powerSaveBlocker.stop).toHaveBeenCalledWith(5);
			power.activity(true);
			power.configure(false);
			expect(powerSaveBlocker.stop).toHaveBeenCalledTimes(2);
			power.configure(true);
		} finally { power.dispose(); }
		expect(powerSaveBlocker.stop).toHaveBeenCalledTimes(3);
		expect(powerMonitor.listenerCount("resume")).toBe(0);
	});
	it("休眠释放阻止器，唤醒刷新代理与界面", () => {
		const resume = vi.fn();
		const notice = vi.fn();
		const power = installDesktopPower(resume, notice);
		try {
			power.configure(true); power.activity(true);
			powerMonitor.emit("suspend");
			expect(powerSaveBlocker.stop).toHaveBeenCalledWith(5);
			expect(notice).toHaveBeenCalledWith(expect.stringContaining("网络请求可能中断"));
			powerMonitor.emit("resume");
			expect(resume).toHaveBeenCalledOnce();
			expect(session.defaultSession.forceReloadProxyConfig).toHaveBeenCalledOnce();
			expect(powerSaveBlocker.start).toHaveBeenCalledTimes(2);
		} finally { power.dispose(); }
	});
});

describe("原生菜单", () => {
	it("macOS 菜单新建会话，并从更新后的最近工作区导航", () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const window = new BrowserWindow();
		const open = vi.fn();
		const menu = installDesktopMenu(window, open);
		menu.select("/current");
		menu.workspaces?.(["/first", "/current", "/new"]);
		expect(app.addRecentDocument).toHaveBeenCalledWith("/current");
		const file = menuItems("文件");
		expect(file.find((item) => item.label === "新建会话")?.accelerator).toBe("CmdOrCtrl+N");
		click("新建会话", file);
		expect(window.webContents.send).toHaveBeenCalledWith("gui:command", "new");
		expect(file.some((item) => item.role === "close")).toBe(true);
		const recent = menuItems("最近工作区", file);
		expect(recent.map((item) => item.label)).toEqual(["/current", "/first", "/new"]);
		click("/current", recent);
		expect(open).toHaveBeenCalledWith("/current");
	});
	it.each(["win32", "linux"])("%s 不显示应用菜单，切换工作区仍记录最近文档", (platform) => {
		Object.defineProperty(process, "platform", { value: platform });
		const menu = installDesktopMenu(new BrowserWindow(), vi.fn());
		menu.select("/work");
		menu.select("/work");
		expect(app.addRecentDocument).toHaveBeenCalledExactlyOnceWith("/work");
		expect(Menu.setApplicationMenu).toHaveBeenCalledExactlyOnceWith(null);
	});
	it.each(["image", "canvas"])("右键复制 %s 中的图片", (mediaType) => {
		const window = new BrowserWindow();
		installDesktopMenu(window, vi.fn());
		window.webContents.emit("context-menu", {}, { mediaType, hasImageContents: mediaType === "image", x: 42, y: 90 });
		click("复制");
		expect(window.webContents.copyImageAt).toHaveBeenCalledExactlyOnceWith(42, 90);
	});
	it("链接复制地址，选中文字时只保留原生选区复制", () => {
		const window = new BrowserWindow();
		installDesktopMenu(window, vi.fn());
		const linkURL = "https://example.org/hello?q=1";
		window.webContents.emit("context-menu", {}, { linkURL });
		expect(clipboard.writeText).not.toHaveBeenCalled();
		click("复制");
		expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(linkURL);
		window.webContents.emit("context-menu", {}, { linkURL, selectionText: "hello", editFlags: { canCopy: true } });
		expect(menuItems().find(item => item.label === "复制")?.role).toBe("copy");
	});
	it("输入框右键可以替换拼写或将词添加到词典", () => {
		const window = new BrowserWindow();
		installDesktopMenu(window, vi.fn());
		window.webContents.emit("context-menu", {}, { isEditable: true, misspelledWord: "helo", dictionarySuggestions: ["hello"],
			editFlags: { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true } });
		click("hello");
		expect(window.webContents.replaceMisspelling).toHaveBeenCalledWith("hello");
		click("添加到词典");
		expect(window.webContents.session.addWordToSpellCheckerDictionary).toHaveBeenCalledWith("helo");
	});
});
