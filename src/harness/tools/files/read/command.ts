import { basename } from "node:path";
import type { FileToolsInvocation } from "../runtime/host.ts";
import type { AnalyzedFileIndex } from "../../../workspace/code-index/types.ts";
import type { ByteContent } from "../../../workspace/filesystem/contracts/content.ts";
import type { FileRef } from "../../../workspace/filesystem/contracts/path.ts";
import { fail, isFailed, mapFsError, type ToolOutcome } from "../shared/result.ts";
import { decodeText } from "../../../workspace/filesystem/services/text.ts";
import { detectFileSignature } from "../../../platform/media/file-content.ts";
import { suggestPaths } from "./path-suggestions.ts";
import { PdfError, type PdfDocument, withPdf } from "../../../platform/media/pdf.ts";
import { formatReadRanges, parseReadRanges, type ReadRange } from "../../../platform/text/read-ranges.ts";
import { resolveReadRanges } from "./range.ts";
import { readTextRanges } from "./text.ts";
import type { ReadFileSuccess, ReadParams, ReadPdfPage, ReadPdfSuccess } from "./types.ts";

export interface ReadCommandContext extends Pick<FileToolsInvocation, "filesystem" | "operation" | "observation" | "limits"> {
	analyze(file: FileRef, content: string): Promise<AnalyzedFileIndex | undefined>;
}

interface ReadSelection {
	field: "lines" | "pages";
	ranges: readonly ReadRange[];
}

export async function readFile(
	params: ReadParams,
	context: ReadCommandContext,
): Promise<ToolOutcome<ReadFileSuccess>> {
	const selection = parseSelection(params);
	if (isFailed(selection)) return selection;

	const resolved = await context.filesystem.paths.resolveExisting(
		params.path,
		{ expected: "file", followFinalSymlink: true },
	);
	if (!resolved.ok) {
		if (resolved.error.code !== "not-found") return mapFsError(resolved.error, { notFound: "file" });
		const suggestions = await suggestPaths(context.filesystem, params.path, context.limits.read_suggestion_limit);
		if (context.operation.signal.aborted) return aborted(params.path);
		return mapFsError(resolved.error, {
			notFound: "file",
			message: "File does not exist.",
			...(suggestions.length === 0 ? {} : { next: `Related paths: ${suggestions.join(", ")}` }),
		});
	}
	const file = resolved.value;

	const visibility = await context.filesystem.visibility.evaluate(file);
	if (!visibility.ok) return mapFsError(visibility.error);

	const remember = context.observation.beginRead(file);
	const loaded = await context.filesystem.content.readBytes(
		file,
		{ maxBytes: context.limits.read_max_file_bytes },
	);
	if (!loaded.ok) return mapFsError(loaded.error, { notFound: "file" });
	if (context.operation.signal.aborted) return aborted(file.displayPath);

	const result = await readContent(file, loaded.value, selection, context);
	if (isFailed(result)) return result;
	remember(loaded.value);
	return visibility.value.ignored
		? { ...result, ignored: true, ignore_source: basename(visibility.value.source) }
		: result;
}

async function readContent(
	file: FileRef, content: ByteContent, selection: ReadSelection | undefined, context: ReadCommandContext,
): Promise<ToolOutcome<ReadFileSuccess>> {
	const detected = await detectFileSignature(content.bytes);
	if (context.operation.signal.aborted) return aborted(file.displayPath);
	if (detected?.mime.startsWith("image/")) {
		if (selection) {
			return fail("INVALID_OPERATION", "Range parameters do not apply to image files.", { path: file.displayPath });
		}
		const { signal } = context.operation;
		let processed;
		try {
			const { processInlineImage } = await import("./image.ts");
			processed = await processInlineImage(content.bytes, detected.mime, signal);
		} catch (error) {
			if (signal.aborted) return aborted(file.displayPath);
			throw error;
		}
		if (signal.aborted) return aborted(file.displayPath);
		if (!processed) {
			return fail("BINARY_FILE_UNSUPPORTED", "Image cannot be converted to an inline model-supported format.", {
				path: file.displayPath,
				details: { mime_type: detected.mime },
			});
		}
		return {
			path: file.displayPath,
			media_type: "image",
			mime_type: detected.mime,
			content: [`Read image file ${file.displayPath} [${processed.mimeType}]`, ...processed.hints].join("\n"),
			size_bytes: content.sizeBytes,
			version: content.hash,
			image: { data: processed.data, mime_type: processed.mimeType },
			...(processed.hints.length === 0 ? {} : { hints: [...processed.hints] }),
		};
	}
	if (selection?.field === "lines" && detected) {
		return fail("INVALID_OPERATION", "Line ranges apply only to text files.", { path: file.displayPath });
	}
	if (detected?.mime === "application/pdf") return readPdf(file.displayPath, content, selection?.ranges, context);
	if (selection?.field === "pages") {
		return fail("INVALID_OPERATION", "Page ranges apply only to PDF files.", { path: file.displayPath });
	}
	if (detected) {
		const kind = detected.mime.startsWith("audio/") ? "audio" : detected.mime.startsWith("video/") ? "video" : "other";
		return fail("BINARY_FILE_UNSUPPORTED", `${kind} files are not supported by read.`, {
			path: file.displayPath,
			details: { mime_type: detected.mime, extension: detected.ext },
		});
	}

	const decoded = decodeText(content, file.displayPath);
	if (!decoded.ok) return mapFsError(decoded.error, { notFound: "file" });
	return readTextRanges(file, decoded.value, selection?.ranges, context);
}

async function readPdf(
	path: string,
	content: ByteContent,
	ranges: readonly ReadRange[] | undefined,
	context: ReadCommandContext,
): Promise<ToolOutcome<ReadPdfSuccess>> {
	const { signal } = context.operation;
	try {
		return await withPdf(content.bytes, signal, readPages);
	} catch (error) {
		if (signal.aborted) return aborted(path);
		if (!(error instanceof PdfError)) throw error;
		return fail("BINARY_FILE_UNSUPPORTED", error.message, {
			path, details: { mime_type: "application/pdf", ...error.details },
		});
	}

	async function readPages(document: PdfDocument): Promise<ToolOutcome<ReadPdfSuccess>> {
		const selected = selectPdfPages(ranges, document.pageCount, context.limits.read_pdf_pages, path);
		if (isFailed(selected)) return selected;

		const pages: ReadPdfPage[] = [];
		for (const pageNumber of selected.numbers) {
			const page = await document.renderPage(pageNumber);
			const label = document.pageLabels?.[pageNumber - 1];
			pages.push({
				number: pageNumber,
				...(label === undefined ? {} : { label }),
				width_points: page.widthPoints,
				height_points: page.heightPoints,
				rotation: page.rotation,
				image: { data: page.bytes.toString("base64"), mime_type: page.mimeType },
			});
		}

		return {
			path,
			media_type: "pdf",
			mime_type: "application/pdf",
			size_bytes: content.sizeBytes,
			version: content.hash,
			total_pages: document.pageCount,
			truncated: selected.continuation !== undefined,
			...(selected.continuation === undefined ? {} : { continuation: { pages: selected.continuation } }),
			metadata: document.metadata,
			pages,
		};
	}
}

function selectPdfPages(
	requested: readonly ReadRange[] | undefined,
	totalPages: number,
	limit: number,
	path: string,
): ToolOutcome<{ numbers: number[]; continuation?: string }> {
	const ranges = resolveReadRanges(requested, totalPages, "pages", path);
	if (isFailed(ranges)) return ranges;
	const numbers: number[] = [];
	for (const [index, range] of ranges.entries()) {
		for (let page = range.start; page <= range.end; page += 1) {
			if (numbers.length === limit) {
				return { numbers, continuation: formatReadRanges([{ start: page, end: range.end }, ...ranges.slice(index + 1)]) };
			}
			numbers.push(page);
		}
	}
	return { numbers };
}

function parseSelection(params: ReadParams): ToolOutcome<ReadSelection | undefined> {
	if (params.lines !== undefined && params.pages !== undefined) {
		return fail("INVALID_OPERATION", "lines and pages are mutually exclusive.", { path: params.path });
	}
	const field = params.lines === undefined ? "pages" : "lines";
	const value = params[field];
	if (value === undefined) return;
	const parsed = parseReadRanges(value, field);
	return parsed.ok ? { field, ranges: parsed.value } : fail("INVALID_PATH", parsed.message, { path: params.path });
}

function aborted(path: string) {
	return fail("OPERATION_ABORTED", "Operation aborted.", { path });
}
