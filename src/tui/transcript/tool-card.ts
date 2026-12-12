import { Box, Spacer, Text, TruncatedText, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { sameToolActivity } from "../../harness/runtime/presentation/transcript/activity.ts";
import { toolTarget } from "../../harness/runtime/presentation/transcript/tool-target.ts";
import type { TranscriptItem } from "../../harness/runtime/presentation/transcript/transcript-items.ts";
import type { MessageImage } from "../../harness/runtime/presentation/messages/types.ts";
import { isRecord } from "../../harness/platform/record.ts";
import { bold, line, plain, type Theme } from "../ui/theme.ts";
import { inlineContent, toolOutputText } from "./content.ts";
import { highlightCode } from "./highlight.ts";

type Tool = Extract<TranscriptItem, { kind: "tool" }>;
interface Card {
	tool: Tool["tool"];
	pruned: boolean;
	width: number;
	open: boolean;
	lines: readonly string[];
	images: MessageImage[];
}

function renderCall({ teal, muted, warning, violet }: Theme, { name, args }: Tool["tool"], open: boolean) {
	const target = (open ? plain : line)(toolTarget(name, args));
	const params = isRecord(args) ? args : {};
	switch (name) {
		case "bash": case "powershell":
			return bold((name === "bash" ? "$ " : "PS> ") + (target || "…"));
		case "read": {
			const range = typeof params.lines === "string" ? ":" + line(params.lines)
				: typeof params.pages === "string" ? "  页 " + line(params.pages) : "";
			return bold("read") + " " + teal(target || "…") + warning(range);
		}
		case "grep": case "find": {
			const scope = Array.isArray(params.path) ? params.path.join(", ") : ".";
			const glob = typeof params.glob === "string" ? ` (${params.glob})` : "";
			return bold(name) + " " + teal(name === "grep" ? `/${target}/` : target) + muted(line(` in ${scope}${glob}`));
		}
		case "skill": return violet(bold("[skill]")) + " " + target;
		default: {
			const title = bold(line(name));
			if (target) return title + " " + teal(target);
			const pairs = Object.entries(params).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
			return title + muted(line(" " + pairs.join(" ")));
		}
	}
}

// 沿用 Pi ToolExecutionComponent 的布局。调用和结果共用一个 Box。
export function toolCard(theme: Theme, { tool, pruned }: Tool, width: number, open: boolean, previous?: Card): Card {
	if (previous && previous.width === width && previous.open === open && previous.pruned === pruned
		&& sameToolActivity(previous.tool, tool)) return previous;
	const { state, output, durationMs } = tool;
	const fill = state === "failed" ? theme.failure : state === "completed" ? theme.success : theme.field;
	const padding = width >= 8 ? 2 : 0;
	const box = new Box(padding, 1, fill);
	const call = renderCall(theme, tool, open);
	const status = state === "failed" ? theme.danger("  失败") : state === "stopped" ? theme.warning("  已停止")
		: state === "unavailable" ? theme.muted("  无结果") : state === "completed" ? "" : theme.muted("  …");
	if (!open) {
		const available = width - 2 * padding - visibleWidth(status);
		box.addChild(new TruncatedText(truncateToWidth(call, available, "…") + status));
		return { tool, pruned, width, open, lines: box.render(width), images: [] };
	}

	box.addChild(new Text(call + status, 0, 0));
	const result = output?.preview;
	const parts = result ? inlineContent(result.content, () => toolOutputText(result)) : [];
	const images = parts.filter(part => typeof part !== "string");
	const text = plain(parts.filter(part => typeof part === "string").join("\n")).trimEnd();
	if (text) {
		box.addChild(new Spacer());
		const path = tool.name === "read" && toolTarget(tool.name, tool.args);
		const body = state === "failed" ? theme.danger(text) : result?.view === "diff" ? theme.diff(text)
			: path ? highlightCode(theme, text, path.split(".").at(-1)).join("\n") : theme.muted(text);
		box.addChild(new Text(body, 0, 0));
	}
	const info = [pruned && "已裁剪", result?.facts, durationMs !== undefined && `耗时 ${durationMs} ms`].filter(Boolean).join("  ·  ");
	if (info) box.addChild(new Text("\n" + theme.muted(line(info)), 0, 0));
	if (output?.fullId) box.addChild(new TruncatedText(theme.accent("查看完整输出 ›")));
	return { tool, pruned, width, open, lines: box.render(width), images };
}
