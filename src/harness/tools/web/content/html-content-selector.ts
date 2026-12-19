import { isProbablyReaderable, Readability } from "@mozilla/readability";

import type { HtmlReadabilityOptions } from "./types.ts";
import type { PageAnalysis } from "./html-page-analyzer.ts";
import { comparableText, normalizeText, uniqueHeading } from "./html-values.ts";

type HtmlTextSource = "readability" | "semantic" | "body";
type ContentQuality = ReturnType<typeof analyzeQuality>;

interface SelectedHtmlContent {
	source: HtmlTextSource;
	root: Element;
	title: string | undefined;
	blockCount: number;
}

const SEMANTIC_SELECTOR = 'main, [role="main"], article, [itemprop="articleBody"]';
const FORM_SELECTOR = "form, input, select, textarea, button";
const OUTPUT_NOISE_SELECTOR = [
	"header, nav, footer, aside", FORM_SELECTOR,
	...["navigation", "complementary", "button", "menu", "menuitem", "listbox", "option", "combobox", "search", "toolbar", "tablist"]
		.map(role => `[role="${role}"]`),
	'[aria-haspopup], [placeholder], [contenteditable="true"]',
	'[slot="tooltip-content"], [slot="dropdown-items"], [slot="selected-item"], [slot*="sort"]',
	...["recommend", "related", "sidebar", "trending"].map(name => `[class*="${name}"], [id*="${name}"]`),
].join(", ");
const QUALITY_STRUCTURE_SELECTOR = `a, li, h1, h2, h3, h4, h5, h6, p, pre, code, table, img, picture, video, audio, ${FORM_SELECTOR}`;

/** 依次尝试 Readability、语义根和 body。返回空时调用方使用结构化正文或页面元数据。 */
export function selectHtmlContent(
	document: Document,
	options: HtmlReadabilityOptions,
	{ metadata, textCandidates }: PageAnalysis,
): SelectedHtmlContent | undefined {
	const { heading, documentTitle } = metadata;
	let focused: { root: Element; score: number } | undefined;
	let semantic: { root: Element; score: number; quality: ContentQuality } | undefined;
	let maxReadableLength = Infinity;
	for (const root of document.querySelectorAll(SEMANTIC_SELECTOR)) {
		const quality = analyzeQuality(root, heading);
		if (!quality.hasPrimaryTitle) continue;
		const score = qualityScore(quality);
		if (!focused || score > focused.score) focused = { root, score };
		if ((!semantic || score > semantic.score) && passesQuality(quality, "semantic")) {
			semantic = { root, score, quality };
		}
		// 避免长侧栏淹没有独立标题的短媒体正文。
		if (heading && quality.mediaCount) {
			maxReadableLength = Math.min(maxReadableLength, Math.max(quality.textLength * 4, quality.textLength + 400));
		}
	}

	const input = syntheticReadabilityDocument(document, focused?.root ?? document.body, documentTitle);
	const readable = selectReadable(input, options.charThreshold, heading, maxReadableLength);
	if (readable) return readable;
	if (semantic) return finishSelection("semantic", semantic.root, semantic.quality);
	if (textCandidates.length) return;

	const quality = analyzeQuality(document.body, heading);
	if ((metadata.title || metadata.description) && !passesQuality(quality, "body")) return;
	return finishSelection("body", document.body, quality);
}

function selectReadable(
	input: Document,
	charThreshold: number,
	heading: string | undefined,
	maxLength: number,
): SelectedHtmlContent | undefined {
	if (!isProbablyReaderable(input)) return;
	const readable = new Readability(input, {
		charThreshold,
		// Readability 的正文容器固定为 Element，直接保留节点而不重新解析 HTML。
		serializer: node => node as Element,
	}).parse();
	if (!readable?.content?.hasChildNodes()) return;
	const quality = analyzeQuality(readable.content, heading);
	if (quality.textLength > maxLength || !passesQuality(quality, "readability")) return;
	return finishSelection("readability", readable.content, { blockCount: quality.blockCount, title: normalizeText(readable.title) });
}

function syntheticReadabilityDocument(document: Document, candidateRoot: Element, documentTitle: string | undefined): Document {
	const synthetic = document.cloneNode(false) as Document;
	const html = synthetic.createElement("html");
	const head = synthetic.createElement("head");
	if (documentTitle !== undefined) {
		const titleNode = synthetic.createElement("title");
		titleNode.textContent = documentTitle;
		head.append(titleNode);
	}
	const body = synthetic.createElement("body");
	const children = candidateRoot === document.body ? candidateRoot.childNodes : [candidateRoot];
	for (const child of children) body.append(child.cloneNode(true));
	html.append(head, body);
	synthetic.append(html);
	return synthetic;
}

function finishSelection(source: HtmlTextSource, root: Element, { title, blockCount }: Pick<ContentQuality, "title" | "blockCount">): SelectedHtmlContent {
	removeHtmlOutputNoise(root);
	return { source, root, title, blockCount };
}

function analyzeQuality(root: Element, primaryTitle: string | undefined) {
	const text = normalizedText(root);
	const textLength = text.length;
	const linkedTextByListItem = new Map<Element, number>();
	const headings: Element[] = [];
	let linkTextLength = 0;
	let headingCount = 0;
	let paragraphCount = 0;
	let codeCount = 0;
	let tableCount = 0;
	let mediaCount = 0;
	let formCount = 0;
	for (const element of root.querySelectorAll(QUALITY_STRUCTURE_SELECTOR)) {
		const tag = element.localName;
		if (tag === "li") linkedTextByListItem.set(element, 0);
		else if (tag === "a") {
			const length = normalizedText(element).length;
			linkTextLength += length;
			// 文档顺序保证所有祖先 li 已登记，嵌套列表逐层累计链接文字。
			for (let parent = element.parentElement; parent && parent !== root; parent = parent.parentElement) {
				const linked = linkedTextByListItem.get(parent);
				if (linked !== undefined) linkedTextByListItem.set(parent, linked + length);
			}
		} else if (/^h[1-6]$/u.test(tag)) {
			headingCount++;
			if (tag === "h1") headings.push(element);
		} else if (tag === "p") paragraphCount++;
		else if (tag === "pre" || tag === "code") codeCount++;
		else if (tag === "table") tableCount++;
		else if (tag === "img" || tag === "picture" || tag === "video" || tag === "audio") mediaCount++;
		else formCount++;
	}

	let shortLinkItems = 0;
	for (const [item, linked] of linkedTextByListItem) {
		if (!linked) continue;
		const length = normalizedText(item).length;
		if (length > 0 && length <= 100 && linked / length >= 0.6) shortLinkItems++;
	}
	const comparableTitle = comparableText(primaryTitle);
	return {
		textLength,
		linkDensity: textLength === 0 ? 0 : Math.min(1, linkTextLength / textLength),
		shortLinkListRatio: linkedTextByListItem.size ? shortLinkItems / linkedTextByListItem.size : 0,
		headingCount, paragraphCount, codeCount, tableCount, mediaCount, formCount,
		blockCount: paragraphCount + codeCount + tableCount,
		noiseRatio: textLength === 0 ? 0 : Math.min(1, noiseTextLength(root) / textLength),
		hasPrimaryTitle: !comparableTitle || comparableText(text).includes(comparableTitle),
		title: uniqueHeading(headings),
	};
}

function passesQuality(quality: ContentQuality, source: HtmlTextSource): boolean {
	const { textLength, blockCount, mediaCount, headingCount } = quality;
	if (!quality.hasPrimaryTitle || (!textLength && !mediaCount)) return false;
	if (quality.noiseRatio >= 0.5 || (quality.formCount > 2 && !blockCount)) return false;
	if (quality.paragraphCount < 3 && (quality.linkDensity > 0.55 || quality.shortLinkListRatio > 0.6)) return false;
	if (source === "readability") return textLength >= 120 || blockCount >= 2;
	return textLength >= (source === "semantic" ? 40 : 80) || blockCount > 0 || headingCount > 0 || mediaCount > 0;
}

function qualityScore(quality: ContentQuality): number {
	return Math.min(quality.textLength, 8_000)
		+ quality.paragraphCount * 120
		+ quality.headingCount * 80
		+ quality.codeCount * 160
		+ quality.tableCount * 200
		+ quality.mediaCount * 120
		- quality.linkDensity * 2_000
		- quality.shortLinkListRatio * 1_500
		- quality.noiseRatio * 3_000;
}

function noiseTextLength(root: Element): number {
	const noise = new Set(root.querySelectorAll(OUTPUT_NOISE_SELECTOR));
	let length = 0;
	for (const node of noise) {
		let parent = node.parentElement;
		while (parent && parent !== root && !noise.has(parent)) parent = parent.parentElement;
		if (!parent || parent === root) length += normalizedText(node).length;
	}
	return length;
}

export function removeHtmlOutputNoise(root: Element): void {
	root.querySelectorAll(OUTPUT_NOISE_SELECTOR).forEach((node) => node.remove());
}

function normalizedText(root: Element): string {
	return normalizeText(root.textContent) ?? "";
}
