import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

import { comparableText, parseHttpUrl, positiveDimension } from "./html-values.ts";
import { removeAvatarImages } from "./html-avatar-filter.ts";
import { selectHtmlAnchor } from "./html-anchor.ts";
import { removeHtmlOutputNoise, selectHtmlContent } from "./html-content-selector.ts";
import { extractDeferredContent } from "./html-deferred-content.ts";
import { analyzeHtmlPage, type PageAnalysis, type TextCandidate } from "./html-page-analyzer.ts";
import type { ContentConversion, HtmlReadabilityOptions } from "./types.ts";
import type { WebFetchFailureDetails, WebFetchTextSource } from "../core/types.ts";
import { selectedImageUrls, selectPrimaryImage } from "./html-image-selection.ts";

const UNSAFE_HTML_SELECTOR = [
	"script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed",
	"[hidden]", '[aria-hidden="true"]',
].join(", ");

const turndown = new TurndownService({
	headingStyle: "atx",
	codeBlockStyle: "fenced",
	fence: "```",
	bulletListMarker: "-",
	emDelimiter: "*",
	strongDelimiter: "**",
	linkStyle: "inlined",
	preformattedCode: true,
});
turndown.use(gfm);

/** 仅在读取 HTML 正文时加载 DOM 和转换器。 */
export function htmlToMarkdown(
	html: string,
	finalUrl: string,
	mime: string,
	options: HtmlReadabilityOptions,
	charset: string | undefined,
	mediaEnabled: boolean,
): ContentConversion | WebFetchFailureDetails {
	let { document } = parseHTML(html);
	const fragment = new URL(finalUrl).hash;
	let anchor: string | undefined;
	if (fragment !== "") {
		const selection = selectHtmlAnchor(document, fragment);
		if ("status" in selection) return selection;
		document = selection.document;
		anchor = selection.anchor;
	}
	const analysis = analyzeHtmlPage(document, finalUrl, mime, mediaEnabled);
	const deferred = extractDeferredContent(document);
	const deferredFragments = deferred.evidence;
	const selected = selectDocumentBody(document, finalUrl, options, analysis, mediaEnabled, anchor !== undefined);
	const title = analysis.metadata.heading ?? selected.title ?? analysis.metadata.title;
	const deferredSections = deferred.fragments
		.map((fragment) => fragmentToMarkdown(fragment, document, finalUrl))
		.filter((fragment) => fragment.length > 0);
	const text = composeSections(title, selected, analysis, deferredSections);
	const primaryImage = mediaEnabled ? selectPrimaryImage(analysis.imageCandidates, selected.mediaUrls) : undefined;
	const primaryMediaUrl = primaryImage?.secureUrl ?? primaryImage?.url;
	return {
		text,
		format: "markdown",
		analysis: {
			pageKind: analysis.pageKind,
			textSource: selected.source,
			omissions: analysis.omissions,
			deferredFragments,
			...(primaryMediaUrl !== undefined ? { primaryMedia: { url: primaryMediaUrl } } : {}),
		},
		contentType: mime,
		...(charset ? { charset } : {}),
		...(title ? { title } : {}),
		...(anchor !== undefined ? { anchor } : {}),
	};
}

interface SelectedBody {
	text: string;
	source: WebFetchTextSource;
	blockCount: number;
	title?: string | undefined;
	structured?: TextCandidate | undefined;
	mediaUrls: Set<string>;
}

function selectDocumentBody(
	document: Document,
	finalUrl: string,
	options: HtmlReadabilityOptions,
	analysis: PageAnalysis,
	mediaEnabled: boolean,
	anchored: boolean,
): SelectedBody {
	if (!analysis.omissions.some(item => item.reason === "client_rendered")) {
		removeUnsafeNodes(document);
		absolutizeUrls(document.documentElement, finalUrl);
		removeAvatarImages(document);
		const selection = anchored
			? { root: document.body, source: "semantic" as const, blockCount: document.body.childElementCount, title: undefined }
			: selectHtmlContent(document, options, analysis);
		if (selection) {
			const { root, source, title, blockCount } = selection;
			return {
				text: markdownFromHtml(root),
				source, title, blockCount,
				mediaUrls: mediaEnabled ? selectedImageUrls(root, finalUrl) : new Set(),
			};
		}
	}

	const structured = analysis.textCandidates.find(candidate => candidate.kind === "article_body")
		?? analysis.textCandidates[0];
	return {
		text: structured?.text ?? "",
		source: "metadata",
		blockCount: structured ? 1 : 0,
		structured,
		mediaUrls: new Set(),
	};
}

interface OutputSection {
	text: string;
	comparable: string;
}

function composeSections(
	title: string | undefined,
	selected: SelectedBody,
	analysis: PageAnalysis,
	deferred: string[],
): string {
	const sections: OutputSection[] = [];
	const metadataLines: string[] = [];
	if (title !== undefined) metadataLines.push(`# ${title}`);
	if (analysis.metadata.authors.length > 0) {
		metadataLines.push(`**Author:** ${analysis.metadata.authors.join(", ")}`);
	}
	if (analysis.metadata.publishedAt !== undefined) metadataLines.push(`**Published:** ${analysis.metadata.publishedAt}`);
	if (analysis.metadata.modifiedAt !== undefined) metadataLines.push(`**Modified:** ${analysis.metadata.modifiedAt}`);

	const main = removeMatchingTitleHeading(selected.text, title);
	appendSection(sections, main);

	const hasSubstantiveMain = selected.structured?.kind === "article_body"
		|| selected.structured === undefined && (selected.blockCount > 0 || comparableText(main).length >= 40);
	const description = analysis.metadata.description;
	if (!hasSubstantiveMain && description !== undefined) appendSection(sections, description);

	for (const candidate of analysis.textCandidates) {
		if (candidate === selected.structured) continue;
		appendSection(
			sections,
			candidate.text,
			candidate.kind === "transcript" ? "Transcript" : "Structured content",
		);
	}

	const deferredSections: OutputSection[] = [];
	for (const fragment of deferred) appendSection(deferredSections, fragment, undefined, sections);
	if (deferredSections.length > 0) {
		const combined = deferredSections.map((section) => section.text).join("\n\n");
		appendSection(sections, combined, "Deferred content");
	}
	return normalizeMarkdown([metadataLines.join("\n\n"), ...sections.map((section) => section.text)].join("\n\n")).trim();
}

function appendSection(
	sections: OutputSection[],
	rawText: string,
	heading?: string,
	additionalExisting: OutputSection[] = [],
): void {
	const text = normalizeMarkdown(rawText).trim();
	const comparable = comparableSectionText(text);
	if (comparable.length === 0) return;
	const existing = [...additionalExisting, ...sections];
	if (existing.some((section) =>
		section.comparable.includes(comparable)
		|| comparable.includes(section.comparable)
	)) {
		return;
	}
	sections.push({
		text: heading === undefined ? text : `## ${heading}\n\n${text}`,
		comparable,
	});
}

function removeMatchingTitleHeading(text: string, title: string | undefined): string {
	const comparableTitle = comparableText(title ?? "");
	if (comparableTitle.length === 0) return text;
	const lines = text.split("\n");
	const index = lines.findIndex((line, lineIndex) => {
		if (lineIndex > 4) return false;
		const match = /^#{1,6}\s+(.+)$/u.exec(line.trim());
		return match !== null && comparableText(match[1] ?? "") === comparableTitle;
	});
	if (index >= 0) lines.splice(index, 1);
	return normalizeMarkdown(lines.join("\n")).trim();
}

function markdownFromHtml(root: Element): string {
	return normalizeMarkdown(turndown.turndown(root.innerHTML)).trim();
}

function fragmentToMarkdown(fragment: DocumentFragment, document: Document, finalUrl: string): string {
	const root = document.createElement("div");
	root.append(fragment);
	removeUnsafeNodes(root);
	removeHtmlOutputNoise(root);
	absolutizeUrls(root, finalUrl);
	removeAvatarImages(root);
	return markdownFromHtml(root);
}

function normalizeMarkdown(value: string): string {
	return value
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => line.replace(/[ \t]+$/g, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n");
}

function comparableSectionText(value: string): string {
	return comparableText(
		value
			.replace(/!\[([^\]]*)\]\(([^)]+)\)/gu, "image $1 $2")
			.replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
			.replace(/^#{1,6}\s+/gmu, "")
			.replace(/^\s*[-+]\s+/gmu, "")
			.replace(/[*_`>|]/gu, ""),
	);
}

function removeUnsafeNodes(root: Document | Element): void {
	root.querySelectorAll(UNSAFE_HTML_SELECTOR).forEach((node) => node.remove());
	for (const image of root.querySelectorAll("img")) {
		const width = positiveDimension(image.getAttribute("width"));
		const height = positiveDimension(image.getAttribute("height"));
		if (width !== undefined && height !== undefined && width <= 2 && height <= 2) image.remove();
	}
}

function absolutizeUrls(root: Element, finalUrl: string): void {
	for (const node of root.querySelectorAll("a[href], img[src]")) {
		const attribute = node.localName === "a" ? "href" : "src";
		const url = parseHttpUrl(node.getAttribute(attribute), finalUrl);
		if (url) node.setAttribute(attribute, url.href);
		else if (attribute === "href") node.removeAttribute("href");
		else node.remove();
	}
}
