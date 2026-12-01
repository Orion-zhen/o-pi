import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Canvas, createCanvas } from "@napi-rs/canvas";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { installationRoot, packaging } from "../runtime/paths.ts";

const TARGET_SCALE = 2;
const MAX_PAGE_DIMENSION = 2_000;
const MAX_EMBEDDED_IMAGE_PIXELS = 16_000_000;
const MAX_CANVAS_BYTES = MAX_PAGE_DIMENSION * MAX_PAGE_DIMENSION * 4;

const METADATA_FIELDS = {
	Title: "title", Author: "author", Subject: "subject", Keywords: "keywords", Creator: "creator", Producer: "producer",
	CreationDate: "creation_date", ModDate: "modification_date", PDFFormatVersion: "pdf_version",
} as const;
type PdfMetadata = Partial<Record<(typeof METADATA_FIELDS)[keyof typeof METADATA_FIELDS], string>>;

interface RenderedPdfPage {
	widthPoints: number;
	heightPoints: number;
	rotation: number;
	bytes: Buffer;
	mimeType: "image/png";
}

export interface PdfDocument {
	readonly pageCount: number;
	readonly metadata: PdfMetadata;
	readonly pageLabels: readonly string[] | null;
	renderPage(pageNumber: number): Promise<RenderedPdfPage>;
	readPageText(pageNumber: number): Promise<string>;
}

type PdfFailure =
	| { stage: "parse"; reason: "invalid-document" | "password-required" }
	| { stage: "render"; reason: "invalid-dimensions" | "render-failed"; page: number };

export class PdfError extends Error {
	constructor(message: string, readonly details: PdfFailure) { super(message); }
}

export async function withPdf<T>(bytes: Uint8Array, signal: AbortSignal, read: (pdf: PdfDocument) => Promise<T>): Promise<T> {
	signal.throwIfAborted();
	const [pdfjs, { createCanvas }] = await Promise.all([
		import("pdfjs-dist/legacy/build/pdf.mjs"),
		import("@napi-rs/canvas"),
	]);
	signal.throwIfAborted();
	const assets = packaging === "source"
		? path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")))
		: path.join(installationRoot(), "pdf");
	if (packaging !== "source") pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(assets, "pdf.worker.mjs")).href;
	const task = pdfjs.getDocument({
		// PDF.js 会转移缓冲区，调用方仍持有原始字节。
		data: new Uint8Array(bytes),
		cMapUrl: path.join(assets, "cmaps") + "/",
		standardFontDataUrl: path.join(assets, "standard_fonts") + "/",
		wasmUrl: path.join(assets, "wasm") + "/",
		maxImageSize: MAX_EMBEDDED_IMAGE_PIXELS,
		canvasMaxAreaInBytes: MAX_CANVAS_BYTES,
		stopAtErrors: true,
	});
	let disposal: Promise<void> | undefined;
	// 销毁文档也会取消正在渲染的页面。取消与正常退出共用一次清理。
	const destroy = () => disposal ??= task.destroy().catch(() => { /* 清理失败不覆盖读取结果。 */ });
	signal.addEventListener("abort", destroy, { once: true });
	try {
		const doc = await task.promise.catch(parseFailure);
		signal.throwIfAborted();
		const [metadata, labels] = await Promise.all([doc.getMetadata(), doc.getPageLabels()]);
		signal.throwIfAborted();
		return await read({
			pageCount: doc.numPages, metadata: normalizeMetadata(metadata.info), pageLabels: labels,
			renderPage: (number) => renderPage(doc, number, signal, createCanvas, pdfjs.AnnotationMode.DISABLE),
			readPageText: (number) => readPageText(doc, number, signal),
		});
	} finally {
		signal.removeEventListener("abort", destroy);
		await destroy();
		signal.throwIfAborted();
	}

	function parseFailure(error: unknown): never {
		if (error instanceof pdfjs.PasswordException) {
			throw new PdfError("Password-protected PDFs are not supported.", { stage: "parse", reason: "password-required" });
		}
		if (error instanceof pdfjs.InvalidPDFException) {
			throw new PdfError(error.message, { stage: "parse", reason: "invalid-document" });
		}
		throw error;
	}
}

function normalizeMetadata(info: object): PdfMetadata {
	const metadata: PdfMetadata = {};
	for (const [source, target] of Object.entries(METADATA_FIELDS)) {
		const value: unknown = Reflect.get(info, source);
		if (typeof value === "string" && value.length > 0) metadata[target] = value;
	}
	return metadata;
}

async function renderPage(
	doc: PDFDocumentProxy, pageNumber: number, signal: AbortSignal,
	makeCanvas: typeof createCanvas, annotationMode: number,
): Promise<RenderedPdfPage> {
	signal.throwIfAborted();
	const page = await doc.getPage(pageNumber).catch(renderFailure);
	let canvas: Canvas | undefined;
	try {
		signal.throwIfAborted();
		const base = checkedViewport(page, 1);
		const scale = Math.min(TARGET_SCALE, MAX_PAGE_DIMENSION / base.width, MAX_PAGE_DIMENSION / base.height);
		const viewport = checkedViewport(page, scale);
		const dimension = (size: number) => Math.min(MAX_PAGE_DIMENSION, Math.ceil(size));
		canvas = makeCanvas(dimension(viewport.width), dimension(viewport.height));
		const task = page.render({
			// @ts-expect-error PDF.js 在 Node 中使用 @napi-rs/canvas，公开类型仅声明浏览器画布。
			canvas, viewport, annotationMode,
		});
		await task.promise.catch(renderFailure);
		signal.throwIfAborted();
		const bytes = await canvas.encode("png");
		signal.throwIfAborted();
		return { widthPoints: base.width, heightPoints: base.height, rotation: page.rotate, bytes, mimeType: "image/png" };
	} finally {
		page.cleanup();
		if (canvas) { canvas.width = 0; canvas.height = 0; }
	}

	function renderFailure(error: unknown): never {
		const message = error instanceof Error && error.message ? error.message : `PDF page ${pageNumber} could not be rendered.`;
		throw new PdfError(message, { stage: "render", reason: "render-failed", page: pageNumber });
	}
}

function checkedViewport(page: PDFPageProxy, scale: number) {
	const viewport = page.getViewport({ scale });
	if (![viewport.width, viewport.height].every((size) => Number.isFinite(size) && size > 0)) {
		throw new PdfError(`PDF page ${page.pageNumber} has invalid dimensions.`, { stage: "render", reason: "invalid-dimensions", page: page.pageNumber });
	}
	return viewport;
}

async function readPageText(doc: PDFDocumentProxy, number: number, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	const page = await doc.getPage(number);
	try {
		signal.throwIfAborted();
		const content = await page.getTextContent();
		signal.throwIfAborted();
		const parts: string[] = [];
		for (const item of content.items) {
			if ("str" in item) parts.push(item.str, item.hasEOL ? "\n" : "");
		}
		return parts.join("").replace(/[^\S\n]+\n/g, "\n").trim();
	} finally {
		page.cleanup();
	}
}
