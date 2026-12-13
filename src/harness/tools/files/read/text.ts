import type { TextContent } from "../../../workspace/filesystem/contracts/content.ts";
import type { FileRef } from "../../../workspace/filesystem/contracts/path.ts";
import { textSource, type TextSlice } from "./slice.ts";
import { fail, isFailed, type ToolOutcome } from "../shared/result.ts";
import type { ReadCommandContext } from "./command.ts";
import { formatReadSegment, formatReadStructureContext } from "./presenter.ts";
import { formatReadRanges, type ReadRange, type ResolvedReadRange } from "../../../platform/text/read-ranges.ts";
import { readStructureContext } from "./structure.ts";
import { resolveReadRanges } from "./range.ts";
import type { ReadStructureContext, ReadSuccess, ReadTextSegment } from "./types.ts";

/** 从同一快照提取全部范围，行数只计正文，结构提示共享字节预算。 */
export async function readTextRanges(
	file: FileRef,
	content: TextContent,
	requested: readonly ReadRange[] | undefined,
	context: ReadCommandContext,
): Promise<ToolOutcome<ReadSuccess>> {
	const { totalLines, newline, slice } = textSource(content.text);
	const ranges = resolveReadRanges(requested, totalLines, "lines", file.displayPath);
	if (isFailed(ranges)) return ranges;
	const segments: ReadTextSegment[] = [];
	let remainingBytes = context.limits.read_bytes;
	let remainingLines = context.limits.read_lines;
	let continuation: ReadSuccess["continuation"];
	let analysis: ReturnType<ReadCommandContext["analyze"]> | undefined;
	for (const [index, range] of ranges.entries()) {
		if (context.operation.signal.aborted) return fail("OPERATION_ABORTED", "Operation aborted.", { path: file.displayPath });
		const wrapperBytes = ranges.length > 1 ? Buffer.byteLength(formatReadSegment("\n", range.start, range.end)) : 0;
		const maxBytes = remainingBytes - wrapperBytes;
		const initial = maxBytes > 0 && remainingLines > 0 ? slice(range, remainingLines, maxBytes) : undefined;
		if (!initial) {
			if (!segments.length) return fail("OUTPUT_LIMIT_EXCEEDED", "A single line exceeds the output limit.", { path: file.displayPath });
			continuation = { lines: formatReadRanges(ranges.slice(index)) };
			break;
		}
		const part = await withStructure(initial, range, maxBytes);
		if (context.operation.signal.aborted) return fail("OPERATION_ABORTED", "Operation aborted.", { path: file.displayPath });
		segments.push({
			content: part.content,
			start_line: part.startLine,
			end_line: part.endLine,
			...(part.structure && { structure: part.structure }),
		});
		remainingBytes -= wrapperBytes + part.bytes;
		remainingLines -= part.endLine - part.startLine + 1;
		if (part.truncated) {
			continuation = { lines: formatReadRanges([{ start: part.endLine + 1, end: range.end }, ...ranges.slice(index + 1)]) };
			break;
		}
	}
	return {
		path: file.displayPath,
		segments,
		total_lines: totalLines,
		size_bytes: content.sizeBytes,
		version: content.hash,
		encoding: "utf-8",
		newline,
		bom: content.hasBom,
		truncated: continuation !== undefined,
		...(continuation === undefined ? {} : { continuation }),
	};

	// 每次读取只分析一次。结构提示占用正文预算时，逐次缩短正文并重选提示。
	async function withStructure(initial: TextSlice, range: ResolvedReadRange, maxBytes: number): Promise<TextSlice & { structure?: ReadStructureContext }> {
		const partial = requested !== undefined;
		const maxSymbols = context.limits.read_outline_symbols;
		if (!partial && (!initial.truncated || !maxSymbols)) return initial;
		analysis ??= context.analyze(file, content.text).catch(() => undefined);
		const index = await analysis;
		if (!index || context.operation.signal.aborted) return initial;

		let part = initial;
		while (true) {
			const structure = readStructureContext(index, { startLine: part.startLine, endLine: part.endLine, partial }, maxSymbols);
			if (!structure) return part;
			const hint = formatReadStructureContext(structure);
			const bytes = hint === undefined ? 0 : Buffer.byteLength(hint) + 1;
			if (part.bytes + bytes <= maxBytes) return { ...part, structure, bytes: part.bytes + bytes };
			if (bytes >= maxBytes) return initial;
			const shorter = slice(range, part.endLine - part.startLine + 1, maxBytes - bytes);
			if (!shorter) return initial;
			part = shorter;
		}
	}
}
