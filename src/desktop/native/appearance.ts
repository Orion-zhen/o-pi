import { nativeTheme, type BrowserWindow } from "electron";
import { release } from "node:os";
import type { DesktopAppearance, DesktopAppearanceResult } from "../../gui/shared/protocol/desktop.ts";
import { GUI_BACKGROUNDS } from "../../gui/shared/theme.ts";

export function installDesktopAppearance(window: BrowserWindow): (value: DesktopAppearance) => DesktopAppearanceResult {
	const material = process.platform === "darwin" ? "vibrancy"
		: process.platform === "linux" ? "compositor"
		: process.platform === "win32" && Number(release().split(".")[2]) >= 22621 ? "acrylic" : "none";
	let transparent = false;
	const update = () => {
		const enabled = transparent && !nativeTheme.prefersReducedTransparency && !nativeTheme.shouldUseHighContrastColors;
		if (material === "vibrancy") window.setVibrancy(enabled ? "hud" : null);
		if (material === "acrylic") window.setBackgroundMaterial(enabled ? "acrylic" : "none");
		window.setBackgroundColor(enabled && material !== "none" ? "#00000000" : GUI_BACKGROUNDS[nativeTheme.shouldUseDarkColors ? "dark" : "light"]);
	};
	nativeTheme.on("updated", update);
	window.once("closed", () => nativeTheme.off("updated", update));
	return (value) => {
		transparent = value.transparent;
		nativeTheme.themeSource = value.theme;
		update();
		return { transparencySupported: material !== "none", dark: nativeTheme.shouldUseDarkColors };
	};
}
