import { isRecord } from "../../../platform/record.ts";
import type { WebFetchOmission, WebFetchPageKind as PageKind } from "../core/types.ts";
import type { HtmlPage } from "./types.ts";
import { createAvatarClassifier } from "./html-avatar-filter.ts";
import { DECORATIVE_PATTERN, imageSources, type ImageCandidate } from "./html-image-selection.ts";
import { httpUrlWithoutFragment, normalizeText, positiveDimension, schemaType, uniqueHeading } from "./html-values.ts";

interface PageMetadata {
	title: string | undefined;
	description: string | undefined;
	documentTitle: string | undefined;
	heading: string | undefined;
	authors: string[];
	publishedAt: string | undefined;
	modifiedAt: string | undefined;
}

export interface TextCandidate {
	kind: "article_body" | "transcript";
	text: string;
}

export interface PageAnalysis {
	metadata: PageMetadata;
	pageKind: PageKind;
	textCandidates: TextCandidate[];
	imageCandidates: ImageCandidate[];
	omissions: WebFetchOmission[];
}

const JSON_LD_MAX_TOTAL_CHARS = 256_000;
const JSON_LD_MAX_SCRIPTS = 64;
const JSON_LD_MAX_OBJECTS = 500;
const JSON_LD_MAX_NODES = 2_000;
const JSON_LD_MAX_DEPTH = 20;
const IMAGE_PAGE_TEXT_LIMIT = 160;

const ARTICLE_TYPES = new Set([
	"article", "newsarticle", "blogposting", "report", "review", "scholarlyarticle", "techarticle", "socialmediaposting",
]);
const ENTITY_RANK = { video: 4, audio: 3, article: 2, image: 1 };

interface JsonLdFacts {
	pageKind?: keyof typeof ENTITY_RANK;
	title?: { value: string; rank: number };
	description?: { value: string; rank: number };
	authors: string[];
	publishedAt: string | undefined;
	modifiedAt: string | undefined;
	textCandidates: TextCandidate[];
	imageCandidates: ImageCandidate[];
	limited: boolean;
}

/** 从已解析页面提取正文、元数据和图片候选，不保留 DOM 节点或脚本源码。 */
export function analyzeHtmlPage({ document, scripts }: HtmlPage, finalUrl: string, mime: string, mediaEnabled: boolean): PageAnalysis {
	const base = document.querySelector("base[href]")?.getAttribute("href");
	const baseUrl = httpUrlWithoutFragment(normalizeText(base), finalUrl) ?? finalUrl;
	const documentTitle = normalizeText(document.querySelector("title")?.textContent);
	const headingElements = document.querySelectorAll("h1");
	const heading = uniqueHeading(headingElements);
	const meta = collectMeta(document, baseUrl, mediaEnabled);
	const jsonLd = collectJsonLd(document, baseUrl, mediaEnabled);
	const title = meta.ogTitle ?? jsonLd.title?.value ?? meta.twitterTitle ?? documentTitle;
	const description = meta.ogDescription ?? jsonLd.description?.value ?? meta.twitterDescription ?? meta.description;
	const { textLength, hasMedia } = visibleBodyFacts(document.body);
	const dom = collectDomPresence(document);
	const omissions: WebFetchOmission[] = [];
	if (dom.iframe) omissions.push({ kind: "embedded_content", reason: "iframe_not_fetched" });
	if (jsonLd.limited) omissions.push({ kind: "structured_data", reason: "invalid_or_limited" });
	if (scripts !== "none" && !textLength && !hasMedia && !jsonLd.textCandidates.length) {
		omissions.push({ kind: "interactive_content", reason: "client_rendered" });
	}
	const imageCandidates = mediaEnabled ? [...meta.ogImages, ...meta.twitterImages, ...jsonLd.imageCandidates] : [];
	if (mediaEnabled) {
		const primaryHeading = headingElements.length === 1 ? headingElements[0] : undefined;
		collectDomImages(document, baseUrl, primaryHeading, imageCandidates);
	}
	return {
		metadata: {
			title, description, documentTitle, heading,
			authors: uniqueStrings([...jsonLd.authors, ...meta.authors]),
			publishedAt: jsonLd.publishedAt,
			modifiedAt: jsonLd.modifiedAt,
		},
		pageKind: mimeKind(mime) ?? jsonLd.pageKind ?? openGraphKind(meta.ogType) ?? dom.kind
			?? (dom.image && textLength < IMAGE_PAGE_TEXT_LIMIT ? "image" : "generic"),
		textCandidates: jsonLd.textCandidates,
		imageCandidates,
		omissions,
	};
}

function collectMeta(document: Document, baseUrl: string, mediaEnabled: boolean) {
	const authors: string[] = [];
	const ogImages: ImageCandidate[] = [];
	const twitterImages: ImageCandidate[] = [];
	let description: string | undefined;
	let ogTitle: string | undefined;
	let ogDescription: string | undefined;
	let ogType: string | undefined;
	let twitterTitle: string | undefined;
	let twitterDescription: string | undefined;
	let currentImage: ImageCandidate | undefined;
	for (const meta of document.querySelectorAll("meta")) {
		const content = normalizeText(meta.getAttribute("content"));
		if (!content) continue;
		const property = meta.getAttribute("property")?.trim().toLowerCase();
		const name = meta.getAttribute("name")?.trim().toLowerCase();
		const twitter = name ?? property;
		if (name === "author") authors.push(content);
		if (name === "description") description ??= content;
		if (property === "og:title") ogTitle ??= content;
		if (property === "og:description") ogDescription ??= content;
		if (property === "og:type") ogType ??= content;
		if (twitter === "twitter:title") twitterTitle ??= content;
		if (twitter === "twitter:description") twitterDescription ??= content;

		if (!mediaEnabled) continue;
		if (twitter === "twitter:image" || twitter === "twitter:image:src") {
			const image = imageCandidate("primary", "twitter", content, baseUrl);
			if (image) twitterImages.push(image);
		}
		if (property === "og:image" || property === "og:image:url") {
			currentImage = imageCandidate("primary", "open_graph", content, baseUrl);
			if (currentImage) ogImages.push(currentImage);
			continue;
		}
		if (!currentImage) continue;
		if (property === "og:image:secure_url") {
			const secureUrl = httpUrlWithoutFragment(content, baseUrl);
			if (secureUrl) currentImage.secureUrl = secureUrl;
		} else if (property === "og:image:width" || property === "og:image:height") {
			const dimension = positiveDimension(content);
			if (dimension) currentImage[property === "og:image:width" ? "width" : "height"] = dimension;
		} else if (property === "og:image:alt") currentImage.alt = content;
	}
	return { authors, description, ogTitle, ogDescription, ogType, twitterTitle, twitterDescription, ogImages, twitterImages };
}

function collectJsonLd(document: Document, baseUrl: string, mediaEnabled: boolean): JsonLdFacts {
	const facts: JsonLdFacts = {
		authors: [], publishedAt: undefined, modifiedAt: undefined,
		textCandidates: [], imageCandidates: [], limited: false,
	};
	let totalChars = 0;
	let scriptCount = 0;
	let objectCount = 0;
	let nodeCount = 0;
	for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
		const source = script.textContent?.trim();
		if (!source) continue;
		totalChars += source.length;
		if (++scriptCount > JSON_LD_MAX_SCRIPTS || totalChars > JSON_LD_MAX_TOTAL_CHARS) {
			facts.limited = true;
			break;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(source);
		} catch {
			facts.limited = true;
			continue;
		}
		const pending = [{ value: parsed, depth: 0, pageEntity: true }];
		for (let item = pending.pop(); item; item = pending.pop()) {
			const { value, depth, pageEntity } = item;
			if (++nodeCount > JSON_LD_MAX_NODES) {
				facts.limited = true;
				return facts;
			}
			if (depth > JSON_LD_MAX_DEPTH) {
				facts.limited = true;
				continue;
			}
			const array = Array.isArray(value);
			if (!array) {
				if (!isRecord(value)) continue;
				if (++objectCount > JSON_LD_MAX_OBJECTS) {
					facts.limited = true;
					return facts;
				}
				extractJsonLdRecord(value, baseUrl, facts, pageEntity, mediaEnabled);
			}
			// 数组的所有元素都计入预算，对象只遍历非 @context 的容器字段。
			const children: Iterable<[string | number, unknown]> = array ? value.entries() : Object.entries(value);
			for (const [key, child] of children) {
				if (!array && (key === "@context" || child === null || typeof child !== "object")) continue;
				if (nodeCount + pending.length >= JSON_LD_MAX_NODES) {
					facts.limited = true;
					break;
				}
				pending.push({ value: child, depth: depth + 1, pageEntity: pageEntity && (array || key === "@graph") });
			}
		}
	}
	return facts;
}

function extractJsonLdRecord(
	record: Record<string, unknown>,
	baseUrl: string,
	facts: JsonLdFacts,
	pageEntity: boolean,
	mediaEnabled: boolean,
): void {
	const types = stringValues(record["@type"]).map(schemaType);
	const kind = pageKindFromJsonLdTypes(types);
	if (pageEntity && (kind || types.includes("webpage"))) {
		const rank = kind ? ENTITY_RANK[kind] : 0;
		if (kind && (!facts.pageKind || rank > ENTITY_RANK[facts.pageKind])) facts.pageKind = kind;
		const title = firstString(record.headline) ?? firstString(record.name);
		if (title && (!facts.title || rank > facts.title.rank)) facts.title = { value: title, rank };
		const description = firstString(record.description);
		if (description && (!facts.description || rank > facts.description.rank)) facts.description = { value: description, rank };
		for (const author of arrayValues(record.author)) {
			const name = typeof author === "string" ? normalizeText(author) : isRecord(author) ? firstString(author.name) : undefined;
			if (name) facts.authors.push(name);
		}
		const publishedAt = firstString(record.datePublished) ?? firstString(record.uploadDate);
		const modifiedAt = firstString(record.dateModified);
		facts.publishedAt ??= publishedAt;
		facts.modifiedAt ??= modifiedAt;
		const articleBody = firstString(record.articleBody);
		if (articleBody) facts.textCandidates.push({ kind: "article_body", text: articleBody });
		const transcript = firstString(record.transcript);
		if (transcript) facts.textCandidates.push({ kind: "transcript", text: transcript });
	}
	if (!mediaEnabled) return;
	collectJsonLdImages(record.image, "primary", baseUrl, facts.imageCandidates);
	collectJsonLdImages(record.thumbnailUrl, "thumbnail", baseUrl, facts.imageCandidates);
	if (types.includes("imageobject")) {
		collectJsonLdImages(record.url, "primary", baseUrl, facts.imageCandidates);
		collectJsonLdImages(record.contentUrl, "content", baseUrl, facts.imageCandidates);
	}
}

function collectJsonLdImages(value: unknown, role: ImageCandidate["role"], baseUrl: string, output: ImageCandidate[]): void {
	for (const item of arrayValues(value)) {
		const image = isRecord(item) ? item : undefined;
		const url = image ? firstString(image.contentUrl) ?? firstString(image.url) : item;
		if (typeof url !== "string") continue;
		const candidate = imageCandidate(role, "json_ld", url, baseUrl);
		if (!candidate) continue;
		if (image) setImageAttributes(candidate, image.width, image.height, firstString(image.caption) ?? firstString(image.name));
		output.push(candidate);
	}
}

function pageKindFromJsonLdTypes(types: string[]): keyof typeof ENTITY_RANK | undefined {
	if (types.includes("videoobject")) return "video";
	if (types.includes("audioobject")) return "audio";
	if (types.includes("imageobject")) return "image";
	if (types.some(value => ARTICLE_TYPES.has(value))) return "article";
}

function firstString(value: unknown): string | undefined {
	return stringValues(value)[0];
}

function stringValues(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(item => stringValues(item));
	const text = typeof value === "string" ? normalizeText(value) : undefined;
	return text ? [text] : [];
}

function arrayValues(value: unknown): unknown[] {
	return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

function uniqueStrings(values: string[]): string[] {
	const seen = new Set<string>();
	return values.filter((item) => {
		const key = item.toLowerCase();
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

function mimeKind(mime: string): PageKind | undefined {
	const type = mime.toLowerCase();
	if (type.startsWith("image/")) return "image";
	if (type.startsWith("video/")) return "video";
	if (type.startsWith("audio/")) return "audio";
}

function openGraphKind(value: string | undefined): PageKind | undefined {
	const type = value?.toLowerCase();
	if (!type) return;
	if (type.startsWith("music.")) return "audio";
	const [kind] = type.split(".", 1);
	if (kind === "article" || kind === "video" || kind === "audio" || kind === "image") return kind;
}

function imageCandidate(
	role: ImageCandidate["role"], source: ImageCandidate["source"], value: string, baseUrl: string,
): ImageCandidate | undefined {
	const url = httpUrlWithoutFragment(normalizeText(value), baseUrl);
	return url === undefined ? undefined : { role, source, url };
}

function collectDomImages(document: Document, baseUrl: string, heading: Element | undefined, output: ImageCandidate[]): void {
	const media = document.querySelectorAll("img[src], img[srcset], video[poster], picture source");
	if (!media.length) return;
	const isAvatar = createAvatarClassifier(baseUrl);
	const ancestors = new Map<Node, number>();
	for (let node: Node | null = heading ?? null; node; node = node.parentNode) ancestors.set(node, ancestors.size);
	// 同分时保持 img、视频封面、picture source 的顺序。
	const { img = [], video = [], source = [] } = Object.groupBy(media, node => node.localName);
	for (const node of [...img, ...video, ...source]) {
		const fallback = node.localName === "source" ? node.closest("picture")?.querySelector("img") : undefined;
		const role = node.localName === "video" ? "poster" : "source";
		for (const item of imageSources(node)) {
			const candidate = imageCandidate(role, "dom", item.url, baseUrl);
			if (!candidate) continue;
			if (fallback) copyImageAttributes(fallback, candidate, ancestors, isAvatar);
			copyImageAttributes(node, candidate, ancestors, isAvatar);
			if (item.width !== undefined) candidate.width = item.width;
			output.push(candidate);
		}
	}
}

function setImageAttributes(candidate: ImageCandidate, rawWidth: unknown, rawHeight: unknown, alt: string | undefined): void {
	const width = dimensionValue(rawWidth);
	const height = dimensionValue(rawHeight);
	if (width !== undefined) candidate.width = width;
	if (height !== undefined) candidate.height = height;
	if (alt !== undefined) candidate.alt = alt;
}

function dimensionValue(value: unknown): number | undefined {
	if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : undefined;
	return typeof value === "string" ? positiveDimension(value) : undefined;
}

function copyImageAttributes(
	node: Element,
	candidate: ImageCandidate,
	headingAncestors: ReadonlyMap<Node, number>,
	isAvatar: (image: HTMLImageElement) => boolean,
): void {
	const alt = node.getAttribute("alt");
	setImageAttributes(candidate, node.getAttribute("width"), node.getAttribute("height"), normalizeText(alt));
	if (headingAncestors.size) {
		const distance = headingDistance(node, headingAncestors);
		candidate.titleDistance = Math.min(candidate.titleDistance ?? distance, distance);
	}
	candidate.presentation ||= node.getAttribute("role")?.toLowerCase() === "presentation";
	candidate.hidden ||= node.closest('[hidden], [aria-hidden="true"]') !== null
		|| /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:;|$)/iu.test(node.getAttribute("style") ?? "");
	candidate.likelyAvatar ||= node.tagName.toLowerCase() === "img" && isAvatar(node as HTMLImageElement);
	const hints = [node.getAttribute("id"), node.getAttribute("class"), alt, node.getAttribute("src")].join(" ");
	candidate.likelyDecorative ||= alt?.trim() === "" || DECORATIVE_PATTERN.test(hints);
}

function headingDistance(node: Element, ancestors: ReadonlyMap<Node, number>): number {
	let distance = 0;
	for (let current: Node | null = node; current; current = current.parentNode) {
		const fromHeading = ancestors.get(current);
		if (fromHeading !== undefined) return fromHeading + distance;
		distance++;
	}
	return Number.MAX_SAFE_INTEGER;
}

function visibleBodyFacts(body: Element) {
	let textLength = 0;
	let hasMedia = false;
	let previousWhitespace = true;
	const pending: Node[] = [...body.childNodes];
	while (textLength < IMAGE_PAGE_TEXT_LIMIT) {
		const node = pending.pop();
		if (node === undefined) break;
		if (node.nodeType === 3) {
			const value = node.nodeValue ?? "";
			for (let index = 0; index < value.length && textLength < IMAGE_PAGE_TEXT_LIMIT; index += 1) {
				const whitespace = /\s/u.test(value[index] ?? "");
				if (!whitespace || !previousWhitespace) textLength += 1;
				previousWhitespace = whitespace;
			}
			continue;
		}
		if (node.nodeType !== 1) continue;
		const element = node as Element;
		if (["script", "style", "template", "noscript"].includes(element.localName)
			|| element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") continue;
		if (["img", "picture", "video", "audio"].includes(element.localName)) hasMedia = true;
		for (const child of element.childNodes) pending.push(child);
	}
	return { textLength: previousWhitespace && textLength > 0 ? textLength - 1 : textLength, hasMedia };
}

function collectDomPresence(document: Document) {
	let kind: PageKind | undefined;
	let image = false;
	let iframe = false;
	for (const element of document.querySelectorAll(
		'article, [itemprop="articleBody"], video, audio, picture, img, iframe',
	)) {
		const tag = element.localName;
		if (tag === "article" || element.getAttribute("itemprop") === "articleBody") kind = "article";
		if (tag === "video" && kind !== "article") kind = "video";
		else if (tag === "audio") kind ??= "audio";
		else if (tag === "picture" || tag === "img") image = true;
		else if (tag === "iframe") iframe = true;
	}
	return { kind, image, iframe };
}
