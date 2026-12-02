import type { TuiIconMode } from "../types.ts";

export type ToolCardStatus = "running" | "success" | "error" | "warning";
type IconName = ToolCardStatus | "neutral" | "git";

const icons: Record<TuiIconMode, Record<IconName, string>> = {
	ascii: { running: "*", success: "+", error: "x", warning: "!", neutral: "-", git: "git" },
	unicode: { running: "●", success: "✓", error: "✕", warning: "!", neutral: "·", git: "⑂" },
	nerd: { running: "", success: "", error: "", warning: "", neutral: "", git: "" },
};

let currentMode: TuiIconMode = "unicode";

export function configureTuiIconMode(mode: TuiIconMode): void {
	currentMode = mode;
}

export function tuiIcon(name: IconName): string {
	return icons[currentMode][name];
}
