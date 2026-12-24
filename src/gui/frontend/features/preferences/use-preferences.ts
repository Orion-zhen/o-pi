import { useLayoutEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { animateThemeChange } from "@/ui/theme/transition.ts";
import type { GuiAppearance } from "../../../../protocol/config/preferences.ts";
import { applyThemeColor } from "@/ui/theme/apply.ts";
import { syncAndroidBars } from "@/connection/android.ts";
import { applyMaterials } from "@/ui/theme/materials.ts";

let systemThemeOrigin: HTMLElement | undefined;
export function previewDesktopSystemTheme(origin: HTMLElement, update: () => void): void {
	systemThemeOrigin = origin;
	try { flushSync(update); }
	finally { systemThemeOrigin = undefined; }
}

let themePreview: GuiAppearance["theme"] | undefined;
const themeListeners = new Set<() => void>();
function subscribeThemePreview(listener: () => void): () => void {
	themeListeners.add(listener);
	return () => { themeListeners.delete(listener); };
}
export function setThemePreview(theme: GuiAppearance["theme"] | undefined): void {
	themePreview = theme;
	for (const listener of themeListeners) listener();
}

export const genericFamilies = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "emoji", "math", "fangsong"]);

export function fontFamily(fonts: readonly string[], kind: "ui" | "code"): string {
	const fallback = kind === "ui" ? "system-ui, sans-serif" : "ui-monospace, monospace";
	const families = fonts.map((font) => genericFamilies.has(font.toLowerCase()) ? font.toLowerCase()
		: `"${font.replace(/[\u0000-\u001f\u007f"\\]/g, (character) => `\\${character.charCodeAt(0).toString(16)} `)}"`);
	return [...families, fallback].join(", ");
}

/** 应用于根节点，Portal 菜单和弹窗也共享配色与排版。 */
export function usePreferences(value: GuiAppearance | undefined, reportError: (message: string) => void): void {
	const preview = useSyncExternalStore(subscribeThemePreview, () => themePreview);
	useLayoutEffect(() => {
		if (value) applyMaterials(value.materials);
	}, [value?.materials]);
	useLayoutEffect(() => {
		if (!value) return;
		const root = document.documentElement;
		const theme = preview ?? value.theme;
		const previous = root.dataset.theme;
		const origin = theme === "system" && (previous === "dark" || previous === "light") ? systemThemeOrigin : undefined;
		if (!origin) root.dataset.theme = theme;
		if (window.opiAndroid) return syncAndroidBars(window.opiAndroid, theme);
		if (!window.opi) return;
		const cancel = new AbortController();
		const apply = () => { if (!cancel.signal.aborted) root.dataset.theme = theme; };
		const transparent = value.materials.enabled && value.materials.desktop;
		void window.opi.setAppearance({ theme, transparent }).then(
			({ transparencySupported, dark }) => {
				if (cancel.signal.aborted) return;
				root.dataset.desktopTransparencySupported = String(transparencySupported);
				if (!origin) return;
				if (dark === (previous === "dark")) return apply();
				const media = window.matchMedia("(prefers-color-scheme: dark)");
				const reveal = () => animateThemeChange(origin, apply);
				if (media.matches === dark) reveal();
				else media.addEventListener("change", reveal, { once: true, signal: cancel.signal });
			},
			(error: unknown) => {
				if (cancel.signal.aborted) return;
				apply();
				reportError(error instanceof Error ? error.message : String(error));
			},
		);
		return () => cancel.abort();
	}, [preview, value?.theme, value?.materials.enabled, value?.materials.desktop, reportError]);
	useLayoutEffect(() => {
		if (value) applyThemeColor(value.theme_color);
	}, [value?.theme_color]);
	useLayoutEffect(() => {
		if (!value) return;
		const root = document.documentElement;
		root.style.setProperty("--gui-font-ui", fontFamily(value.fonts.ui, "ui"));
		root.style.setProperty("--gui-font-code", fontFamily(value.fonts.code, "code"));
		root.style.setProperty("--text-ui", `${value.font_sizes.ui / 16}rem`);
		root.style.setProperty("--text-body", `${value.font_sizes.chat / 16}rem`);
		root.style.setProperty("--text-code", `${value.font_sizes.code / 16}rem`);
		root.style.setProperty("--inline-code-scale", String(value.font_sizes.code / value.font_sizes.chat));
	}, [value]);
}
