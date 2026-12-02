import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { formatToolCard } from "../../../components/tool-card.ts";
import { joinParts } from "../../../components/text.ts";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { lsEntrySchema } from "../../../../harness/file-tools/ls/types.ts";
import { isPlainRecord } from "../../../../harness/file-tools/pi/guards.ts";
import { fallbackTextResult, textComponent, type TextRenderContext, type ToolResult } from "../../text-result.ts";
import { displayToolPath, formatFailureCard, stringArg } from "./shared.ts";

const fields = { path: Type.String(), entries: Type.Array(Type.Pick(lsEntrySchema, ["type", "path", "link_target"])) };
const lsCard = Type.Union([
	Type.Object({ ...fields, truncated: Type.Literal(false) }),
	Type.Object({ ...fields, truncated: Type.Literal(true), total_entries: Type.Number() }),
]);

export function renderLsCall(
	args: unknown,
	theme: Pick<Theme, "fg" | "bold">,
	context: TextRenderContext,
): Text {
	const text = textComponent(context.lastComponent);
	text.setText(context.isPartial ? formatLsCall(args, theme, context.cwd) : "");
	return text;
}

export function renderLsResult(
	result: ToolResult,
	options: { expanded: boolean },
	theme: Pick<Theme, "fg" | "bold">,
	context: TextRenderContext,
): Text {
	const text = textComponent(context.lastComponent);
	text.setText(formatLsResult(result, options.expanded, theme, context.args, context.cwd));
	return text;
}

function formatLsCall(args: unknown, theme: Pick<Theme, "fg" | "bold">, cwd: string): string {
	return formatToolCard({ tool: "ls", status: "running", target: lsTarget(args, cwd), summary: "listing directory" }, theme);
}

function formatLsResult(
	result: ToolResult,
	expanded: boolean,
	theme: Pick<Theme, "fg" | "bold">,
	args: unknown,
	cwd: string,
): string {
	const details = result.details;
	if (!Check(lsCard, details)) {
		return formatFailureCard("ls", lsTarget(args, cwd), details, args, expanded, theme) ?? fallbackTextResult(result, expanded, theme, 20);
	}
	const dirs = details.entries.filter((entry) => entry.type === "directory").length;
	const files = details.entries.filter((entry) => entry.type === "file").length;
	const total = details.truncated ? details.total_entries : details.entries.length;
	const header = formatToolCard({
		tool: "ls",
		status: "success",
		target: details.path,
		summary: joinParts([`${total} entries`, `${dirs} dirs`, `${files} files`, details.truncated ? "truncated" : undefined]),
	}, theme);
	if (!expanded) return header;
	const lines = details.entries.map((entry) => {
		const suffix = entry.type === "directory" ? "/" : entry.type === "symlink" && entry.link_target ? ` -> ${entry.link_target}` : "";
		return `${entry.path}${suffix}`;
	});
	return [header, "", ...lines.map((line) => theme.fg("toolOutput", line))].join("\n");
}

function lsTarget(args: unknown, cwd: string): string {
	const record = isPlainRecord(args) ? args : {};
	return displayToolPath(stringArg(record["path"]) ?? ".", cwd);
}
