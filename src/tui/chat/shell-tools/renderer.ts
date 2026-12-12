import { truncateToVisualLines, type Theme } from "../../render.ts";
import { fallbackTextResult, textComponent } from "../text-result.ts";
import type { ToolRenderers } from "../../render.ts";
import { Text, type Component } from "@earendil-works/pi-tui";

const COLLAPSED_COMMAND_LINES = 5;

interface ShellRendererState {
	startedAt?: number | undefined;
}

interface ShellCallRenderContext {
	expanded: boolean;
	executionStarted: boolean;
	lastComponent: Component | undefined;
	state: ShellRendererState;
}

class ShellCallComponent implements Component {
	private readonly text = new Text("", 0, 0);
	private content = "";
	private expanded = false;

	update(content: string, expanded: boolean): void {
		this.content = content;
		this.text.setText(content);
		this.expanded = expanded;
	}

	render(width: number): readonly string[] {
		if (this.expanded) return this.text.render(width);
		return truncateToVisualLines(this.content, COLLAPSED_COMMAND_LINES, width).visualLines;
	}

	invalidate(): void {
		this.text.invalidate();
	}
}

/** 命令收起时只显示最近五个视觉行，展开后显示完整内容。 */
export function renderShellCall(
	args: unknown,
	theme: Pick<Theme, "fg" | "bold">,
	context: ShellCallRenderContext,
	prompt = "$",
): Component {
	if (context.executionStarted && context.state.startedAt === undefined) {
		context.state.startedAt = Date.now();
	}

	const component = context.lastComponent instanceof ShellCallComponent ? context.lastComponent : new ShellCallComponent();
	component.update(formatShellCall(args, theme, prompt), context.expanded);
	return component;
}

function formatShellCall(args: unknown, theme: Pick<Theme, "fg" | "bold">, prompt: string): string {
	const params = typeof args === "object" && args !== null ? args : {};
	const command = "command" in params && typeof params.command === "string" ? params.command : "";
	const commandDisplay = command.length > 0 ? command : theme.fg("toolOutput", "...");
	const timeoutSuffix = "timeout" in params && typeof params.timeout === "number" && params.timeout > 0
		? theme.fg("muted", ` (timeout ${params.timeout}s)`)
		: "";
	return theme.fg("toolTitle", theme.bold(`${prompt} ${commandDisplay}`)) + timeoutSuffix;
}

export const renderShellResult: NonNullable<ToolRenderers["renderResult"]> = (result, options, theme, context) => {
	const text = textComponent(context.lastComponent);
	const start = context.state.startedAt;
	const elapsed = options.isPartial && typeof start === "number" ? Date.now() - start : context.durationMs;
	const timing = elapsed === undefined ? "" : theme.fg("dim", (options.isPartial ? "Elapsed " : "Took ") + (elapsed / 1000).toFixed(1) + "s");
	text.setText([fallbackTextResult(result, options.expanded, theme), timing].filter(Boolean).join("\n"));
	return text;
};
