import { basename } from "node:path";
import type { FileToolLimits } from "../limits.ts";
import type { ByteContent, ContentVersion } from "../../../workspace/filesystem/contracts/content.ts";
import type { FileRef } from "../../../workspace/filesystem/contracts/path.ts";
import type { FsOperationContext } from "../../../workspace/filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../../workspace/filesystem/contracts/workspace.ts";
import { fail, isFailed, mapFsError, type ToolOutcome } from "../shared/result.ts";
import { decodeText } from "../../../workspace/filesystem/services/text.ts";
import { detectFileType } from "./media.ts";
import { suggestPaths } from "./path-suggestions.ts";
import type { ProcessInlineImage, ReadStructureSource } from "./ports.ts";
import { PdfError, type PdfDocument, type withPdf } from "../../../platform/media/pdf.ts";
import { formatReadRanges, parseReadRanges, type ReadRange } from "../../../platform/text/read-ranges.ts";
import { resolveReadRanges } from "./range.ts";
import { readTextRanges } from "./text.ts";
import type { ReadFileSuccess, ReadParams, ReadPdfPage, ReadPdfSuccess } from "./types.ts";

export interface ReadObservationStore {
	beginRead(file: FileRef): (version: ContentVersion) => void;
}

export interface ReadCommandContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly observation: ReadObservationStore;
	readonly limits: Readonly<Pick<FileToolLimits,
		"read_bytes" | "read_max_file_bytes" | "read_lines" | "read_pdf_pages" | "read_suggestion_limit">>;
	readonly structure: ReadStructureSource;
	readonly processImage: ProcessInlineImage;
	readonly withPdf: typeof withPdf;
}

/** Reads one guarded workspace file and composes only read-owned optional ports. */
export async function readFile(
	params: ReadParams,
	context: ReadCommandContext,
): Promise<ToolOutcome<ReadFileSuccess>> {
	const ranges = parseRanges(params);
	if ("status" in ranges) return ranges;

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

	const visibility = await context.filesystem.visibility.evaluate(file, "explicit-read");
	if (!visibility.ok) return mapFsError(visibility.error);
	const { ignored, source } = visibility.value;
	const ignoreSource = ignored && source !== undefined ? basename(source) : undefined;

	const remember = context.observation.beginRead(file);
	const loaded = await context.filesystem.content.readBytes(
		file,
		{ maxBytes: context.limits.read_max_file_bytes },
	);
	if (!loaded.ok) return mapFsError(loaded.error, { notFound: "file" });
	if (context.operation.signal.aborted) return aborted(file.displayPath);

	const result = await readContent(file, loaded.value, ranges, context);
	if (isFailed(result)) return result;
	remember(loaded.value);
	if (ignoreSource !== undefined) {
		result.ignored = true;
		result.ignore_source = ignoreSource;
	}
	return result;
}

async function readContent(
	file: FileRef, content: ByteContent, ranges: ParsedReadRanges, context: ReadCommandContext,
): Promise<ToolOutcome<ReadFileSuccess>> {
	const detected = await detectFileType(content.bytes);
	if (context.operation.signal.aborted) return aborted(file.displayPath);
	if (detected?.kind === "image") {
		if (ranges.lines !== undefined || ranges.pages !== undefined) {
			return fail("INVALID_OPERATION", "Range parameters do not apply to image files.", { path: file.displayPath });
		}
		const { signal } = context.operation;
		let processed;
		try {
			processed = await context.processImage(content.bytes, detected.mime, signal);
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
			content: [`Read image file [${processed.mimeType}]`, ...processed.hints].join("\n"),
			size_bytes: content.sizeBytes,
			version: content.hash,
			image: { data: processed.data, mime_type: processed.mimeType },
			...(processed.hints.length === 0 ? {} : { hints: [...processed.hints] }),
		};
	}
	if (detected?.kind === "pdf") {
		if (ranges.lines !== undefined) {
			return fail("INVALID_OPERATION", "Line ranges apply only to text files.", { path: file.displayPath });
		}
		return readPdf(file.displayPath, content, ranges.pages, context);
	}
	if (detected !== undefined) {
		if (ranges.lines !== undefined) {
			return fail("INVALID_OPERATION", "Line ranges apply only to text files.", { path: file.displayPath });
		}
		if (ranges.pages !== undefined) {
			return fail("INVALID_OPERATION", "Page ranges apply only to PDF files.", { path: file.displayPath });
		}
		return fail("BINARY_FILE_UNSUPPORTED", `${detected.kind} files are not supported by read.`, {
			path: file.displayPath,
			details: { mime_type: detected.mime, extension: detected.ext },
		});
	}
	if (ranges.pages !== undefined) {
		return fail("INVALID_OPERATION", "Page ranges apply only to PDF files.", { path: file.displayPath });
	}

	const decoded = decodeText(content, file.displayPath);
	if (!decoded.ok) return mapFsError(decoded.error, { notFound: "file" });
	return readTextRanges(file, decoded.value, ranges.lines, context);
}

async function readPdf(
	path: string,
	content: ByteContent,
	ranges: readonly ReadRange[] | undefined,
	context: ReadCommandContext,
): Promise<ToolOutcome<ReadPdfSuccess>> {
	const { signal } = context.operation;
	try {
		return await context.withPdf(content.bytes, signal, readPages);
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

function parseRanges(params: ReadParams): ParsedReadRanges | ToolOutcome<never> {
	if (params.lines !== undefined && params.pages !== undefined) {
		return fail("INVALID_OPERATION", "lines and pages are mutually exclusive.", { path: params.path });
	}
	if (params.lines !== undefined) {
		const parsed = parseReadRanges(params.lines, "lines");
		if (!parsed.ok) return fail("INVALID_PATH", parsed.message, { path: params.path });
		return { lines: parsed.value };
	}
	if (params.pages !== undefined) {
		const parsed = parseReadRanges(params.pages, "pages");
		if (!parsed.ok) return fail("INVALID_PATH", parsed.message, { path: params.path });
		return { pages: parsed.value };
	}
	return {};
}

interface ParsedReadRanges {
	readonly lines?: readonly ReadRange[];
	readonly pages?: readonly ReadRange[];
}

function aborted(path: string) {
	return fail("OPERATION_ABORTED", "Operation aborted.", { path });
}
