import { Box, Spacer, Text, TruncatedText, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { sameToolActivity } from "../../client/chat/tool-activity.ts";
import { toolDisplayArgs } from "../../client/chat/tool-target.ts";
import type { TranscriptItem } from "../../client/chat/items.ts";
import type { MessageImage } from "../../protocol/messages.ts";
import { bold, line, plain, type Theme } from "../ui/theme.ts";
import { toolPreview } from "./content.ts";
import { highlightCode } from "./highlight.ts";
import { transcriptPadding } from "./layout.ts";

type Tool = Extract<TranscriptItem, { kind: "tool" }>;
interface Card {
	tool: Tool["tool"];
	pruned: boolean;
	width: number;
	open: boolean;
	lines: readonly string[];
	images: MessageImage[];
	fullOutput?: { row: number; id: string };
}

function renderCall({ teal, muted, warning, violet }: Theme, { name, params, target: raw, scope }: ReturnType<typeof toolDisplayArgs>, open: boolean) {
	const target = (open ? plain : line)(raw);
	switch (name) {
		case "bash": case "powershell":
			return bold((name === "bash" ? "$ " : "PS> ") + (target || "…"));
		case "read": {
			const range = typeof params.lines === "string" ? ":" + line(params.lines)
				: typeof params.pages === "string" ? "  页 " + line(params.pages) : "";
			return bold("read") + " " + teal(target || "…") + warning(range);
		}
		case "grep": case "find": {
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

export function toolCard(theme: Theme, { tool, pruned }: Tool, width: number, open: boolean, previous?: Card): Card {
	if (previous && previous.width === width && previous.open === open && previous.pruned === pruned
		&& sameToolActivity(previous.tool, tool)) return previous;
	const card = { tool, pruned, width, open };
	const { state, output, durationMs } = tool;
	const fill = state === "failed" ? theme.failure : state === "completed" ? theme.success : theme.field;
	const padding = transcriptPadding(width);
	const paddingY = 1;
	const args = toolDisplayArgs(tool.name, tool.args);
	const call = renderCall(theme, args, open);
	const status = state === "paused" ? theme.warning("  已暂停") : state === "failed" ? theme.danger("  失败") : state === "stopped" ? theme.warning("  已停止")
		: state === "unavailable" ? theme.muted("  无结果") : state === "completed" ? "" : theme.muted("  …");
	if (!open) {
		const available = width - 2 * padding - visibleWidth(status);
		const title = truncateToWidth(call, available, "…") + status;
		const lines = new TruncatedText(title, padding, paddingY).render(width).map(fill);
		return { ...card, lines, images: [] };
	}

	// 沿用 Pi ToolExecutionComponent 的布局，调用和结果共用一个 Box。
	const box = new Box(padding, paddingY, fill);
	box.addChild(new Text(call + status, 0, 0));
	if (!output) return { ...card, lines: box.render(width), images: [] };

	const { preview, fullId } = output;
	const { text: raw, images } = toolPreview(preview);
	const text = plain(raw).trimEnd();
	if (text) {
		box.addChild(new Spacer());
		const path = tool.name === "read" && args.target;
		const body = state === "failed" ? theme.danger(text) : preview.view === "diff" ? theme.diff(text)
			: path ? highlightCode(theme, text, path.split(".").at(-1)).join("\n") : theme.muted(text);
		box.addChild(new Text(body, 0, 0));
	}
	const info = [pruned && "已裁剪", preview.facts, durationMs !== undefined && `耗时 ${durationMs} ms`].filter(Boolean).join("  ·  ");
	if (info) box.addChild(new Text("\n" + theme.muted(line(info)), 0, 0));
	if (!fullId) return { ...card, lines: box.render(width), images };
	box.addChild(new TruncatedText(theme.accent("查看完整输出 ›")));
	const lines = box.render(width);
	const fullOutput = { row: lines.length - paddingY - 1, id: fullId };
	return { ...card, lines, images, fullOutput };
}
