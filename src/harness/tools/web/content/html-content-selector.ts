import { isProbablyReaderable, Readability } from "@mozilla/readability";

import type { HtmlReadabilityOptions } from "./types.ts";
import type { PageAnalysis } from "./html-page-analyzer.ts";
import { comparableText, normalizeText } from "./html-values.ts";

type HtmlTextSource = "readability" | "semantic" | "body";

interface SelectedHtmlContent {
	source: HtmlTextSource;
	root: Element;
	title: string | undefined;
	blockCount: number;
}

interface ContentQuality {
	textLength: number;
	linkDensity: number;
	shortLinkListRatio: number;
	headingCount: number;
	paragraphCount: number;
	blockCount: number;
	codeCount: number;
	tableCount: number;
	mediaCount: number;
	formCount: number;
	noiseRatio: number;
	hasPrimaryTitle: boolean;
	title?: string;
}

const SEMANTIC_SELECTOR = 'main, [role="main"], article, [itemprop="articleBody"]';
const OUTPUT_NOISE_SELECTOR = [
	"header",
	"nav",
	"footer",
	"aside",
	"form",
	"input",
	"select",
	"textarea",
	"button",
	'[role="navigation"]',
	'[role="complementary"]',
	'[role="button"]',
	'[role="menu"]',
	'[role="menuitem"]',
	'[role="listbox"]',
	'[role="option"]',
	'[role="combobox"]',
	'[role="search"]',
	'[role="toolbar"]',
	'[role="tablist"]',
	"[aria-haspopup]",
	"[placeholder]",
	'[contenteditable="true"]',
	'[slot="tooltip-content"]',
	'[slot="dropdown-items"]',
	'[slot="selected-item"]',
	'[slot*="sort"]',
	'[class*="recommend"]',
	'[id*="recommend"]',
	'[class*="related"]',
	'[id*="related"]',
	'[class*="sidebar"]',
	'[id*="sidebar"]',
	'[class*="trending"]',
	'[id*="trending"]',
].join(", ");
const QUALITY_STRUCTURE_SELECTOR = [
	"a", "li", "h1", "h2", "h3", "h4", "h5", "h6", "p", "pre", "code", "table",
	"img", "picture", "video", "audio", "form", "input", "select", "textarea", "button",
].join(", ");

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
	if (semantic) return finishSelection("semantic", semantic.root, semantic.quality, semantic.quality.title);
	if (textCandidates.length) return;

	const quality = analyzeQuality(document.body, heading);
	if ((metadata.title || metadata.description) && !passesQuality(quality, "body")) return;
	return finishSelection("body", document.body, quality, quality.title);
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
	return finishSelection("readability", readable.content, quality, normalizeText(readable.title));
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
	if (candidateRoot === document.body) {
		for (const child of candidateRoot.childNodes) body.append(child.cloneNode(true));
	} else {
		body.append(candidateRoot.cloneNode(true));
	}
	html.append(head, body);
	synthetic.append(html);
	return synthetic;
}

function finishSelection(
	source: HtmlTextSource,
	root: Element,
	quality: ContentQuality,
	title: string | undefined,
): SelectedHtmlContent {
	removeHtmlOutputNoise(root);
	return { source, root, title, blockCount: quality.blockCount };
}

function analyzeQuality(root: Element, primaryTitle: string | undefined): ContentQuality {
	const text = normalizedText(root);
	const textLength = text.length;
	const links: Element[] = [];
	const listItems: Element[] = [];
	const h1Titles: string[] = [];
	let headingCount = 0;
	let paragraphCount = 0;
	let codeCount = 0;
	let tableCount = 0;
	let mediaCount = 0;
	let formCount = 0;
	for (const element of root.querySelectorAll(QUALITY_STRUCTURE_SELECTOR)) {
		const tag = element.localName;
		if (tag === "a") links.push(element);
		else if (tag === "li") listItems.push(element);
		else if (/^h[1-6]$/u.test(tag)) {
			headingCount += 1;
			if (tag === "h1") {
				const title = normalizeText(element.textContent);
				if (title !== undefined) h1Titles.push(title);
			}
		}
		else if (tag === "p") paragraphCount += 1;
		else if (tag === "pre" || tag === "code") codeCount += 1;
		else if (tag === "table") tableCount += 1;
		else if (tag === "img" || tag === "picture" || tag === "video" || tag === "audio") mediaCount += 1;
		else formCount += 1;
	}

	let linkTextLength = 0;
	const linkedTextByListItem = new Map<Element, number>();
	const listItemSet = new Set(listItems);
	for (const link of links) {
		const length = normalizedText(link).length;
		linkTextLength += length;
		let parent = link.parentElement;
		while (parent !== null && parent !== root) {
			if (listItemSet.has(parent)) linkedTextByListItem.set(parent, (linkedTextByListItem.get(parent) ?? 0) + length);
			parent = parent.parentElement;
		}
	}
	const shortLinkItems = listItems.filter((item) => {
		const length = normalizedText(item).length;
		return length > 0 && length <= 100 && (linkedTextByListItem.get(item) ?? 0) / length >= 0.6;
	}).length;
	const noiseLength = topLevelNoiseNodes(root)
		.reduce((sum, node) => sum + normalizedText(node).length, 0);
	const comparableTitle = comparableText(primaryTitle);
	return {
		textLength,
		linkDensity: textLength === 0 ? 0 : Math.min(1, linkTextLength / textLength),
		shortLinkListRatio: listItems.length === 0 ? 0 : shortLinkItems / listItems.length,
		headingCount,
		paragraphCount,
		blockCount: paragraphCount + codeCount + tableCount,
		codeCount,
		tableCount,
		mediaCount,
		formCount,
		noiseRatio: textLength === 0 ? 0 : Math.min(1, noiseLength / textLength),
		hasPrimaryTitle: comparableTitle.length === 0 || comparableText(text).includes(comparableTitle),
		...(h1Titles.length === 1 ? { title: h1Titles[0] } : {}),
	};
}

function passesQuality(quality: ContentQuality, source: HtmlTextSource): boolean {
	if (!quality.hasPrimaryTitle) return false;
	const { blockCount } = quality;
	const titleOrMedia = quality.headingCount > 0 || quality.mediaCount > 0;
	if (quality.textLength === 0 && quality.mediaCount === 0) return false;
	if (quality.noiseRatio >= 0.5) return false;
	if (quality.formCount > 2 && blockCount === 0) return false;
	if (quality.linkDensity > 0.55 && quality.paragraphCount < 3) return false;
	if (quality.shortLinkListRatio > 0.6 && quality.paragraphCount < 3) return false;
	if (source === "readability") return quality.textLength >= 120 || blockCount >= 2;
	if (source === "semantic") return quality.textLength >= 40 || blockCount > 0 || titleOrMedia;
	return quality.textLength >= 80 || blockCount > 0 || titleOrMedia;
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

function topLevelNoiseNodes(root: Element): Element[] {
	const nodes = [...root.querySelectorAll(OUTPUT_NOISE_SELECTOR)];
	const noise = new Set(nodes);
	return nodes.filter((node) => {
		let parent = node.parentElement;
		while (parent !== null && parent !== root) {
			if (noise.has(parent)) return false;
			parent = parent.parentElement;
		}
		return true;
	});
}

export function removeHtmlOutputNoise(root: Element): void {
	root.querySelectorAll(OUTPUT_NOISE_SELECTOR).forEach((node) => node.remove());
}

function normalizedText(root: Element): string {
	return normalizeText(root.textContent) ?? "";
}
