import { app, BrowserWindow, screen, type Rectangle } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bool, compile, int, obj, type Static } from "@earendil-works/pi-schema";
import { GUI_BACKGROUNDS } from "../../gui/shared/theme.ts";

const coordinate = int({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER });
const dimension = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const windowState = obj({ x: coordinate, y: coordinate, width: dimension, height: dimension, maximized: bool() }, { open: true });
type WindowState = Static<typeof windowState>;
const isWindowState = compile(windowState).check;

const minWidth = 420;
const minHeight = 500;

function readState(file: string): WindowState | undefined {
	try {
		const value: unknown = JSON.parse(readFileSync(file, "utf8"));
		return isWindowState(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

function visibleBounds(state: WindowState): Rectangle {
	const area = screen.getDisplayMatching(state).workArea;
	const width = Math.max(minWidth, Math.min(state.width, area.width));
	const height = Math.max(minHeight, Math.min(state.height, area.height));
	return {
		x: Math.max(area.x, Math.min(state.x, area.x + area.width - width)),
		y: Math.max(area.y, Math.min(state.y, area.y + area.height - height)),
		width,
		height,
	};
}

export function createDesktopWindow(icon: string, preload: string) {
	const file = path.join(app.getPath("userData"), "window-state.json");
	const state = readState(file);
	const window = new BrowserWindow({
		...(state ? visibleBounds(state) : { width: 1200, height: 820 }),
		minWidth,
		minHeight,
		title: "opi-desktop",
		icon,
		backgroundColor: GUI_BACKGROUNDS.dark,
		transparent: process.platform === "linux",
		// macOS 需在创建时初始化半透明合成，避免后期开启材质时文字动画触发闪烁。
		...(process.platform === "darwin" ? { vibrancy: "hud" } : {}),
		visualEffectState: "followWindow",
		webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
	});
	if (state?.maximized) window.maximize();
	function saveState() {
		try {
			const next: WindowState = { ...window.getNormalBounds(), maximized: window.isMaximized() };
			writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
		} catch (error) {
			console.error("无法保存窗口状态:", error);
		}
	}
	return { window, saveState };
}
