import type { FileToolLimits } from "../limits.ts";
import type { ByteContent, ContentVersion } from "../../filesystem/contracts/content.ts";
import type { FileRef } from "../../filesystem/contracts/path.ts";
import type { FsOperationContext } from "../../filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../filesystem/contracts/workspace.ts";
import { fail, isFailed, mapFsError, type ToolOutcome } from "../shared/result.ts";
import { shortIgnoreSource } from "../shared/ignore-source.ts";
import { decodeText } from "../../filesystem/services/text.ts";
import { detectFileType } from "./media.ts";
import { suggestPaths } from "./path-suggestions.ts";
import type { InlineImageProcessor, ReadStructureSource } from "./ports.ts";
import type { PdfDocumentHandle, PdfDocumentSource } from "../../media/pdf-types.ts";
import { formatReadRanges, parseReadRanges, type ReadRange } from "../../read-ranges/index.ts";
import { resolveReadRanges } from "./range.ts";
import { readTextRanges } from "./text.ts";
import type { ReadFileSuccess, ReadParams, ReadPdfMetadata, ReadPdfPage, ReadPdfSuccess } from "./types.ts";

export interface ReadObservationStore {
	beginRead(file: FileRef): (version: ContentVersion) => void;
}

export interface ReadCommandContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly observation: ReadObservationStore;
	readonly limits: Readonly<Pick<FileToolLimits,
		"read_bytes" | "read_max_file_bytes" | "read_lines" | "read_pdf_pages" | "read_suggestion_limit">>;
	readonly structure?: ReadStructureSource;
	readonly image: InlineImageProcessor;
	readonly pdf: PdfDocumentSource;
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
	const ignoreSource = ignored && source !== undefined ? shortIgnoreSource(source) : undefined;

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
		const image = await processImage(context.image, context.operation, {
			bytes: content.bytes,
			mimeType: detected.mime,
			path: file.displayPath,
			signal: context.operation.signal,
		});
		if (image === undefined || context.operation.signal.aborted) return aborted(file.displayPath);
		if (!image.ok) {
			return fail("BINARY_FILE_UNSUPPORTED", "Image cannot be converted to an inline model-supported format.", {
				path: file.displayPath,
				details: { mime_type: image.mimeType },
			});
		}
		const processed = image.value;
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
	const opened = await context.pdf.open({
		bytes: content.bytes,
		signal: context.operation.signal,
	});
	if (!opened.ok) {
		if (opened.reason === "aborted" || context.operation.signal.aborted) return aborted(path);
		return fail("BINARY_FILE_UNSUPPORTED", opened.message, {
			path,
			details: { mime_type: "application/pdf", stage: "parse", reason: opened.reason },
		});
	}

	const document = opened.value;
	try {
		if (context.operation.signal.aborted) return aborted(path);
		const selected = selectPdfPages(ranges, document.pageCount, context.limits.read_pdf_pages, path);
		if (isFailed(selected)) return selected;

		const pages: ReadPdfPage[] = [];
		for (const pageNumber of selected.numbers) {
			if (context.operation.signal.aborted) return aborted(path);
			const rendered = await document.renderPage({
				pageNumber,
				signal: context.operation.signal,
			});
			if (!rendered.ok) {
				if (rendered.reason === "aborted" || context.operation.signal.aborted) return aborted(path);
				return fail("BINARY_FILE_UNSUPPORTED", rendered.message, {
					path,
					details: {
						mime_type: "application/pdf",
						stage: "render",
						page: pageNumber,
						reason: rendered.reason,
					},
				});
			}

			const processed = await processImage(context.image, context.operation, {
				bytes: rendered.value.bytes,
				mimeType: rendered.value.mimeType,
				path: `${path}#page=${pageNumber}`,
				signal: context.operation.signal,
			});
			if (processed === undefined || context.operation.signal.aborted) return aborted(path);
			if (!processed.ok) {
				return fail("BINARY_FILE_UNSUPPORTED", `PDF page ${pageNumber} cannot be converted to an inline model-supported format.`, {
					path,
					details: {
						mime_type: processed.mimeType,
						stage: "image-process",
						page: pageNumber,
					},
				});
			}

			const page = rendered.value;
			const label = document.pageLabels?.[pageNumber - 1];
			pages.push({
				number: pageNumber,
				...(label === undefined ? {} : { label }),
				width_points: page.widthPoints,
				height_points: page.heightPoints,
				rotation: page.rotation,
				image: { data: processed.value.data, mime_type: processed.value.mimeType },
				...(processed.value.hints.length === 0 ? {} : { hints: [...processed.value.hints] }),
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
			metadata: readPdfMetadata(document),
			pages,
		};
	} finally {
		await safeDisposePdf(document);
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

function readPdfMetadata(document: PdfDocumentHandle): ReadPdfMetadata {
	const metadata = document.metadata;
	return {
		...(metadata.title === undefined ? {} : { title: metadata.title }),
		...(metadata.author === undefined ? {} : { author: metadata.author }),
		...(metadata.subject === undefined ? {} : { subject: metadata.subject }),
		...(metadata.keywords === undefined ? {} : { keywords: metadata.keywords }),
		...(metadata.creator === undefined ? {} : { creator: metadata.creator }),
		...(metadata.producer === undefined ? {} : { producer: metadata.producer }),
		...(metadata.creationDate === undefined ? {} : { creation_date: metadata.creationDate }),
		...(metadata.modificationDate === undefined ? {} : { modification_date: metadata.modificationDate }),
		...(metadata.pdfVersion === undefined ? {} : { pdf_version: metadata.pdfVersion }),
	};
}

async function safeDisposePdf(document: PdfDocumentHandle): Promise<void> {
	try {
		await document.dispose();
	} catch {
		// 清理失败不能覆盖解析、渲染或图片处理的原始结果。
	}
}

async function processImage(
	processor: InlineImageProcessor,
	operation: FsOperationContext,
	input: Parameters<InlineImageProcessor["process"]>[0],
) {
	try {
		return await processor.process(input);
	} catch (error) {
		if (!operation.signal.aborted) throw error;
		return undefined;
	}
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
