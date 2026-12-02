import { initTheme, ToolExecutionComponent, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { ProcessTerminal, stripTerminalSequences, TuiMainScreen, type Component } from "@earendil-works/pi-tui";
import { beforeAll } from "vitest";
import { withBuiltInRenderers } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/renderers/index.js";
import { registerToolRenderers } from "../../../src/tui/chat/tool-renderers.ts";

beforeAll(() => initTheme("dark", false));

export function toolCard(name: string, args: unknown, { cwd = process.cwd(), previewLocal = true }: {
	cwd?: string; previewLocal?: boolean;
} = {}): ToolExecutionComponent {
	let renderer: ToolRenderers | undefined;
	registerToolRenderers({
		registerToolRenderer(resolve) { renderer = resolve(name, () => withBuiltInRenderers(name, undefined)); },
		registerMessageRenderer() {}, registerEntryRenderer() {},
	}, previewLocal);
	if (!renderer) throw new Error(`No renderer for ${name}`);
	const ui = new TuiMainScreen(new ProcessTerminal());
	ui.requestRender = () => {};
	return new ToolExecutionComponent(name, "call-1", args, { showImages: false }, renderer, ui, cwd);
}

export function cardText(card: Component, width = 160): string {
	return card.render(width).map(line => stripTerminalSequences(line).trimEnd()).join("\n").trim();
}
