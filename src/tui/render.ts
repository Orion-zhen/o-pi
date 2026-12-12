import type { Component, OverlayOptions, TUI } from "@earendil-works/pi-tui";
import type { SessionUI } from "../harness/runtime/session/tool-context.ts";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { Theme } from "./theme/theme.ts";
import type { KeybindingsManager } from "./editor/keybindings.ts";
import type { ToolResult } from "./chat/text-result.ts";
export type { Theme, ThemeColor } from "./theme/theme.ts";
export type { KeybindingsManager } from "./editor/keybindings.ts";
export type { SessionEntry } from "../harness/session/types.ts";
export { PI_BASELINE_VERSION as VERSION } from "../harness/model-services/version.ts";
export { DynamicBorder } from "./components/dynamic-border.ts";
export { renderDiff } from "./components/diff.ts";
export { truncateToVisualLines } from "./components/visual-truncate.ts";
export { CustomEditor } from "./components/custom-editor.ts";

export interface WorkingIndicatorOptions { frames?: string[]; intervalMs?: number }
export interface MathContext { isIdle(): boolean; hasPendingMessages(): boolean; ui: Pick<SessionUI, "notify"> }
export type ContextUsage = NonNullable<ReturnType<import("../harness/runtime/session/recovery.ts").SessionRecovery["getContextUsage"]>>;
export interface InputEvent { source: string; text: string; images?: ImageContent[] }
export interface DialogUI extends SessionUI {
	custom<T>(create: (tui: TUI, theme: Theme, keys: KeybindingsManager, done: (value: T) => void) => Component & { dispose?(): void },
		options?: { overlay?: boolean; overlayOptions?: OverlayOptions }): Promise<T>;
}
export interface ToolRenderResultOptions { expanded: boolean; isPartial: boolean }
export interface ToolRenderContext extends ToolRenderResultOptions {
	args: unknown;
	cwd: string;
	lastComponent: Component | undefined;
	isError: boolean;
	executionStarted: boolean;
	argsComplete: boolean;
	toolCallId: string;
	showImages: boolean;
	durationMs: number | undefined;
	outputPad: number;
	invalidate(): void;
	state: Record<string, unknown>;
	keyText: typeof import("./components/keybinding-hints.ts").keyText;
	keyHint: typeof import("./components/keybinding-hints.ts").keyHint;
}
export interface ToolRenderers {
	renderShell?: "self" | "default";
	renderCall?(args: unknown, theme: Theme, context: ToolRenderContext): Component;
	renderResult?(result: ToolResult, options: ToolRenderResultOptions, theme: Theme, context: ToolRenderContext): Component;
}
