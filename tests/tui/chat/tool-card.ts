import { initTheme } from "../../../src/tui/theme/theme.ts";
import { ToolExecutionComponent } from "../../../src/tui/components/tool-execution.ts";
import { ProcessTerminal, stripTerminalSequences, TuiMainScreen, type Component } from "@earendil-works/pi-tui";
import { beforeAll } from "vitest";
import { toolRenderer } from "../../../src/tui/chat/tool-renderers.ts";

beforeAll(() => initTheme("dark", false));

export function toolCard(name: string, args: unknown, { cwd = process.cwd(), previewLocal = true }: {
	cwd?: string; previewLocal?: boolean;
} = {}): ToolExecutionComponent {
	const renderer = toolRenderer(name, previewLocal);
	if (!renderer) throw new Error(`No renderer for ${name}`);
	const ui = new TuiMainScreen(new ProcessTerminal());
	ui.requestRender = () => {};
	return new ToolExecutionComponent(name, "call-1", args, { showImages: false }, renderer, ui, cwd);
}

export function cardText(card: Component, width = 160): string {
	return card.render(width).map(line => stripTerminalSequences(line).trimEnd()).join("\n").trim();
}
