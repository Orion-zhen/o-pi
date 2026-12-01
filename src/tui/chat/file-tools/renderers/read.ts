import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { formatToolCard } from "../../../components/tool-card.ts";
import { compactWhitespace, formatBytes, formatChars, joinParts, truncateEnd } from "../../../components/text.ts";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { readImageResultSchema, readPdfResultSchema, readTextResultSchema } from "../../../../harness/file-tools/read/types.ts";
import { formatReadTextContent, readPdfRangeLabel, readTextRangeLabel } from "../../../../harness/file-tools/read/presenter.ts";
import { isPlainRecord } from "../../../../harness/file-tools/pi/guards.ts";
import type { PartialTextRenderContext, TextRenderContext, ToolReadResult } from "./contracts.ts";
import { displayToolPath, fallbackTextResult, formatFailureCard, stringArg, textComponent } from "./shared.ts";

const textCard = Type.Object({
	...Type.Pick(readTextResultSchema, ["path", "segments", "total_lines", "truncated", "continuation"]).properties,
	media_type: Type.Optional(Type.Never()),
});
const imageMime = Type.Object({ mime_type: Type.String() });
const imageCard = Type.Object({ ...Type.Pick(readImageResultSchema, ["path", "media_type", "size_bytes", "content"]).properties, image: imageMime });
const pdfCard = Type.Object({
	...Type.Pick(readPdfResultSchema, ["path", "media_type", "size_bytes", "total_pages", "truncated"]).properties,
	pages: Type.Array(Type.Object({ ...readPdfResultSchema.properties.pages.items.properties,
		image: imageMime, hints: Type.Optional(Type.Array(Type.String())),
	})),
});
const readCard = Type.Union([pdfCard, imageCard, textCard]);

export function renderReadCall(
	args: unknown,
	theme: Pick<Theme, "fg" | "bold">,
	context: PartialTextRenderContext,
): Text {
	const text = textComponent(context.lastComponent);
	text.setText(context.isPartial === false ? "" : formatReadCall(args, theme, context.cwd));
	return text;
}

export function renderReadResult(
	result: ToolReadResult,
	options: { expanded: boolean; isPartial: boolean },
	theme: Pick<Theme, "fg" | "bold">,
	context: TextRenderContext,
): Text {
	const text = textComponent(context.lastComponent);
	text.setText(formatReadResult(result, options.expanded, options.isPartial, theme, context.args, context.cwd));
	return text;
}

function formatReadCall(args: unknown, theme: Pick<Theme, "fg" | "bold">, cwd: string): string {
	const record = isPlainRecord(args) ? args : {};
	const rawPath = stringArg(record["path"]);
	const lines = stringArg(record["lines"]);
	const pages = stringArg(record["pages"]);
	const range = joinParts([
		lines === null ? undefined : `lines ${lines}`,
		pages === null ? undefined : `pages ${pages}`,
	]) || "file";
	return formatToolCard({ tool: "read", status: "running", target: displayToolPath(rawPath, cwd), summary: range }, theme);
}

function formatReadResult(
	result: ToolReadResult,
	expanded: boolean,
	isPartial: boolean,
	theme: Pick<Theme, "fg" | "bold">,
	args: unknown,
	cwd: string,
): string {
	const details = Check(readCard, result.details) ? result.details : undefined;
	const target = details?.path ?? readTarget(args, cwd);
	if (isPartial) return formatToolCard({ tool: "read", status: "running", target, summary: "reading file" }, theme);
	const failure = formatFailureCard("read", target, result.details, args, expanded, theme);
	if (failure !== undefined) return failure;
	if (!details) return fallbackTextResult(result, expanded, theme, 10);
	if (details.media_type === undefined) return formatReadTextResult(details, expanded, theme);
	return details.media_type === "image" ? formatReadImageResult(details, expanded, theme) : formatReadPdfResult(details, expanded, theme);
}

function formatReadImageResult(
	details: Static<typeof imageCard>,
	expanded: boolean,
	theme: Pick<Theme, "fg" | "bold">,
): string {
	const header = formatToolCard({
		tool: "read",
		status: "success",
		target: details.path,
		summary: joinParts(["image", details.image.mime_type, formatBytes(details.size_bytes), "attached"]),
	}, theme);
	if (!expanded) return header;
	return `${header}\n\n${theme.fg("toolOutput", details.content)}`;
}

function formatReadPdfResult(
	details: Static<typeof pdfCard>,
	expanded: boolean,
	theme: Pick<Theme, "fg" | "bold">,
): string {
	const header = formatToolCard({
		tool: "read",
		status: "success",
		target: details.path,
		summary: joinParts([
			`pages ${readPdfRangeLabel(details.pages)}/${details.total_pages}`,
			`${details.pages.length} attached`,
			formatBytes(details.size_bytes),
			details.truncated ? "more" : undefined,
		]),
	}, theme);
	if (!expanded) return header;
	const pages = details.pages.flatMap((page) => {
		const label = page.label === undefined || page.label === String(page.number)
			? undefined
			: `label ${truncateEnd(compactWhitespace(page.label), 80)}`;
		const summary = joinParts([
			`page ${page.number}`,
			label,
			page.image.mime_type,
			`${page.width_points}x${page.height_points} pt`,
			page.rotation === 0 ? undefined : `rotation ${page.rotation}`,
		]);
		return [theme.fg("toolOutput", summary), ...(page.hints ?? []).map(hint => theme.fg("toolOutput", `  ${truncateEnd(compactWhitespace(hint), 160)}`))];
	});
	return `${header}\n\n${pages.join("\n")}`;
}

function formatReadTextResult(details: Static<typeof textCard>, expanded: boolean, theme: Pick<Theme, "fg" | "bold">): string {
	const header = formatToolCard({
		tool: "read",
		status: "success",
		target: details.path,
		summary: joinParts([
			`lines ${readTextRangeLabel(details)}/${details.total_lines}`,
			formatChars(details.segments.reduce((sum, segment) => sum + segment.content.length, 0)),
			details.truncated || details.continuation !== undefined ? "more" : undefined,
		]),
	}, theme);
	if (!expanded) return header;
	return `${header}\n\n${theme.fg("toolOutput", formatReadTextContent(details))}`;
}

function readTarget(args: unknown, cwd: string): string {
	const record = isPlainRecord(args) ? args : {};
	return displayToolPath(stringArg(record["path"]), cwd);
}
