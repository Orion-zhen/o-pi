import { isRecord } from "../../../platform/record.ts";
import type { WebFetchOmission, WebFetchPageKind as PageKind } from "../core/types.ts";
import { createAvatarClassifier } from "./html-avatar-filter.ts";
import { imageSources, type ImageCandidate } from "./html-image-selection.ts";
import { httpUrlWithoutFragment, normalizeText, positiveDimension } from "./html-values.ts";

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

interface JsonLdFacts {
	pageKind?: PageKind;
	title?: string;
	titleRank: number;
	description?: string;
	descriptionRank: number;
	authors: string[];
	publishedAt?: string;
	modifiedAt?: string;
	textCandidates: TextCandidate[];
	imageCandidates: ImageCandidate[];
	limited: boolean;
}

interface DomPresence {
	article: boolean;
	video: boolean;
	audio: boolean;
	image: boolean;
	iframe: boolean;
	externalScript: boolean;
}

/** 从已解析页面提取正文、元数据和图片候选，不保留 DOM 节点或脚本源码。 */
export function analyzeHtmlPage(document: Document, finalUrl: string, mime: string, mediaEnabled: boolean): PageAnalysis {
	const base = document.querySelector("base[href]")?.getAttribute("href");
	const baseUrl = httpUrlWithoutFragment(normalizeText(base), finalUrl) ?? finalUrl;
	const documentTitle = normalizeText(document.querySelector("title")?.textContent);
	const headingElements = [...document.querySelectorAll("h1")];
	const headings = headingElements.map(node => normalizeText(node.textContent)).filter(value => value !== undefined);
	const meta = collectMeta(document, baseUrl, mediaEnabled);
	const jsonLd = collectJsonLd(document, baseUrl, mediaEnabled);
	const title = meta.ogTitle ?? jsonLd.title ?? meta.twitterTitle ?? documentTitle;
	const description = meta.ogDescription ?? jsonLd.description ?? meta.twitterDescription ?? meta.description;
	const visibleBody = visibleBodyFacts(document.body);
	const presence = collectDomPresence(document);
	const omissions: WebFetchOmission[] = [];
	if (presence.iframe) omissions.push({ kind: "embedded_content", reason: "iframe_not_fetched" });
	if (jsonLd.limited) omissions.push({ kind: "structured_data", reason: "invalid_or_limited" });
	if ((title || description) && presence.externalScript && !visibleBody.textLength && !visibleBody.hasMedia) {
		omissions.push({ kind: "interactive_content", reason: "client_rendered" });
	}
	const primaryHeading = headingElements.length === 1 ? headingElements[0] : undefined;
	return {
		metadata: {
			title, description, documentTitle,
			heading: headings.length === 1 ? headings[0] : undefined,
			authors: uniqueStrings([...jsonLd.authors, ...meta.authors]),
			publishedAt: jsonLd.publishedAt,
			modifiedAt: jsonLd.modifiedAt,
		},
		pageKind: selectPageKind(mime, jsonLd.pageKind, meta.ogType, presence, visibleBody),
		textCandidates: jsonLd.textCandidates,
		imageCandidates: mediaEnabled
			? [...meta.ogImages, ...meta.twitterImages, ...jsonLd.imageCandidates, ...collectDomImages(document, baseUrl, primaryHeading)]
			: [],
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
		titleRank: -1,
		descriptionRank: -1,
		authors: [],
		textCandidates: [],
		imageCandidates: [],
		limited: false,
	};
	let totalChars = 0;
	let scriptCount = 0;
	let objectCount = 0;
	let nodeCount = 0;
	for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
		const source = script.textContent?.trim() ?? "";
		if (source.length === 0) continue;
		scriptCount += 1;
		totalChars += source.length;
		if (scriptCount > JSON_LD_MAX_SCRIPTS || totalChars > JSON_LD_MAX_TOTAL_CHARS) {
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
		const pending: Array<{ value: unknown; depth: number; pageEntity: boolean }> = [{ value: parsed, depth: 0, pageEntity: true }];
		for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
			nodeCount += 1;
			if (nodeCount > JSON_LD_MAX_NODES) {
				facts.limited = true;
				return facts;
			}
			if (item.depth > JSON_LD_MAX_DEPTH) {
				facts.limited = true;
				continue;
			}
			if (Array.isArray(item.value)) {
				for (const child of item.value) {
					if (nodeCount + pending.length >= JSON_LD_MAX_NODES) {
						facts.limited = true;
						break;
					}
					pending.push({ value: child, depth: item.depth + 1, pageEntity: item.pageEntity });
				}
				continue;
			}
			if (!isRecord(item.value)) continue;
			objectCount += 1;
			if (objectCount > JSON_LD_MAX_OBJECTS) {
				facts.limited = true;
				return facts;
			}
			extractJsonLdRecord(item.value, baseUrl, facts, item.pageEntity, mediaEnabled);
			for (const [key, child] of Object.entries(item.value)) {
				if (key === "@context") continue;
				if (Array.isArray(child) || isRecord(child)) {
					if (nodeCount + pending.length >= JSON_LD_MAX_NODES) {
						facts.limited = true;
						break;
					}
					pending.push({
						value: child,
						depth: item.depth + 1,
						pageEntity: item.pageEntity && key === "@graph",
					});
				}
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
	const types = stringValues(record["@type"]).map(normalizeSchemaType);
	const kind = pageKindFromJsonLdTypes(types);
	if (pageEntity && (kind || types.includes("webpage"))) {
		const rank = pageKindScore(kind);
		if (kind && rank > pageKindScore(facts.pageKind)) facts.pageKind = kind;
		const title = firstString(record.headline) ?? firstString(record.name);
		if (title && rank > facts.titleRank) {
			facts.title = title;
			facts.titleRank = rank;
		}
		const description = firstString(record.description);
		if (description && rank > facts.descriptionRank) {
			facts.description = description;
			facts.descriptionRank = rank;
		}
		for (const author of authorNames(record.author)) facts.authors.push(author);
		const publishedAt = firstString(record.datePublished) ?? firstString(record.uploadDate);
		if (facts.publishedAt === undefined && publishedAt !== undefined) facts.publishedAt = publishedAt;
		const modifiedAt = firstString(record.dateModified);
		if (facts.modifiedAt === undefined && modifiedAt !== undefined) facts.modifiedAt = modifiedAt;
		const articleBody = firstString(record.articleBody);
		if (articleBody !== undefined) facts.textCandidates.push({ kind: "article_body", text: articleBody });
		const transcript = firstString(record.transcript);
		if (transcript !== undefined) facts.textCandidates.push({ kind: "transcript", text: transcript });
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
		if (typeof item === "string") {
			const candidate = imageCandidate(role, "json_ld", item, baseUrl);
			if (candidate !== undefined) output.push(candidate);
			continue;
		}
		if (!isRecord(item)) continue;
		const rawUrl = firstString(item.contentUrl) ?? firstString(item.url);
		if (rawUrl === undefined) continue;
		const candidate = imageCandidate(role, "json_ld", rawUrl, baseUrl);
		if (candidate === undefined) continue;
		const width = dimensionValue(item.width);
		const height = dimensionValue(item.height);
		const alt = firstString(item.caption) ?? firstString(item.name);
		if (width !== undefined) candidate.width = width;
		if (height !== undefined) candidate.height = height;
		if (alt !== undefined) candidate.alt = alt;
		output.push(candidate);
	}
}

function collectDomImages(document: Document, baseUrl: string, primaryHeading: Element | undefined): ImageCandidate[] {
	const isAvatar = createAvatarClassifier(baseUrl);
	const candidates: ImageCandidate[] = [];
	// 同分时保持 img、视频封面、picture source 的顺序。
	const media = document.querySelectorAll("img[src], img[srcset], video[poster], picture source");
	const { img = [], video = [], source = [] } = Object.groupBy(media, node => node.localName);
	for (const node of [...img, ...video, ...source]) {
		const fallback = node.localName === "source" ? node.closest("picture")?.querySelector("img") : undefined;
		const role = node.localName === "video" ? "poster" : "source";
		for (const item of imageSources(node)) {
			const candidate = imageCandidate(role, "dom", item.url, baseUrl);
			if (!candidate) continue;
			if (fallback) copyImageAttributes(fallback, candidate, primaryHeading, isAvatar);
			copyImageAttributes(node, candidate, primaryHeading, isAvatar);
			if (item.width !== undefined) candidate.width = item.width;
			candidates.push(candidate);
		}
	}
	return candidates;
}

function selectPageKind(
	mime: string,
	jsonLdKind: PageKind | undefined,
	openGraphType: string | undefined,
	domPresence: DomPresence,
	visibleBody: VisibleBodyFacts,
): PageKind {
	const mimeKind = pageKindFromMime(mime);
	if (mimeKind !== undefined) return mimeKind;
	if (jsonLdKind !== undefined) return jsonLdKind;
	const openGraphKind = pageKindFromOpenGraph(openGraphType);
	if (openGraphKind !== undefined) return openGraphKind;
	if (domPresence.article) return "article";
	if (domPresence.video) return "video";
	if (domPresence.audio) return "audio";
	if (domPresence.image && visibleBody.textLength < 160) return "image";
	return "generic";
}

function pageKindFromMime(mime: string): PageKind | undefined {
	const normalized = mime.toLowerCase();
	if (normalized.startsWith("image/")) return "image";
	if (normalized.startsWith("video/")) return "video";
	if (normalized.startsWith("audio/")) return "audio";
	return undefined;
}

function pageKindFromJsonLdTypes(types: string[]): PageKind | undefined {
	if (types.includes("videoobject")) return "video";
	if (types.includes("audioobject")) return "audio";
	if (types.includes("imageobject")) return "image";
	if (types.some((value) => ARTICLE_TYPES.has(value))) return "article";
	return undefined;
}

const ARTICLE_TYPES = new Set([
	"article",
	"newsarticle",
	"blogposting",
	"report",
	"review",
	"scholarlyarticle",
	"techarticle",
	"socialmediaposting",
]);

function pageKindFromOpenGraph(value: string | undefined): PageKind | undefined {
	const normalized = value?.trim().toLowerCase();
	if (normalized === undefined) return undefined;
	if (normalized === "article" || normalized.startsWith("article.")) return "article";
	if (normalized === "video" || normalized.startsWith("video.")) return "video";
	if (normalized === "audio" || normalized.startsWith("audio.") || normalized.startsWith("music.")) return "audio";
	if (normalized === "image" || normalized.startsWith("image.")) return "image";
	return undefined;
}

function pageKindScore(kind: PageKind | undefined): number {
	if (kind === "video") return 4;
	if (kind === "audio") return 3;
	if (kind === "article") return 2;
	if (kind === "image") return 1;
	return 0;
}

function normalizeSchemaType(value: string): string {
	const normalized = value.trim().toLowerCase();
	return normalized.split(/[/:#]/u).filter((part) => part.length > 0).at(-1) ?? normalized;
}

function imageCandidate(
	role: ImageCandidate["role"],
	source: ImageCandidate["source"],
	value: string | null,
	baseUrl: string,
): ImageCandidate | undefined {
	const url = httpUrlWithoutFragment(normalizeText(value), baseUrl);
	return url === undefined ? undefined : { role, source, url };
}

function copyImageAttributes(
	node: Element,
	candidate: ImageCandidate,
	primaryHeading: Element | undefined,
	isAvatar: (image: HTMLImageElement) => boolean,
): void {
	const width = positiveDimension(node.getAttribute("width"));
	const height = positiveDimension(node.getAttribute("height"));
	const alt = normalizeText(node.getAttribute("alt"));
	if (width !== undefined) candidate.width = width;
	if (height !== undefined) candidate.height = height;
	if (alt !== undefined) candidate.alt = alt;
	if (primaryHeading !== undefined) {
		const distance = elementDistance(node, primaryHeading);
		candidate.titleDistance = candidate.titleDistance === undefined
			? distance
			: Math.min(candidate.titleDistance, distance);
	}
	candidate.presentation = candidate.presentation === true
		|| node.getAttribute("role")?.toLowerCase() === "presentation";
	candidate.hidden = candidate.hidden === true
		|| node.closest('[hidden], [aria-hidden="true"]') !== null
		|| /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:;|$)/iu.test(node.getAttribute("style") ?? "");
	candidate.likelyAvatar = candidate.likelyAvatar === true
		|| node.tagName.toLowerCase() === "img" && isAvatar(node as HTMLImageElement);
	const hints = [
		node.getAttribute("id"),
		node.getAttribute("class"),
		node.getAttribute("alt"),
		node.getAttribute("src"),
	].filter((value): value is string => value !== null).join(" ");
	candidate.likelyDecorative = candidate.likelyDecorative === true
		|| node.hasAttribute("alt") && node.getAttribute("alt")?.trim() === ""
		|| /(?:^|[^a-z])(logo|icon|sprite|emoji|badge|decorative|decoration)(?:[^a-z]|$)/iu.test(hints);
}

function elementDistance(left: Element, right: Element): number {
	const leftAncestors = new Map<Node, number>();
	let current: Node | null = left;
	let distance = 0;
	while (current !== null) {
		leftAncestors.set(current, distance);
		current = current.parentNode;
		distance += 1;
	}
	current = right;
	distance = 0;
	while (current !== null) {
		const leftDistance = leftAncestors.get(current);
		if (leftDistance !== undefined) return leftDistance + distance;
		current = current.parentNode;
		distance += 1;
	}
	return Number.MAX_SAFE_INTEGER;
}

function dimensionValue(value: unknown): number | undefined {
	if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : undefined;
	return typeof value === "string" ? positiveDimension(value) : undefined;
}

function firstString(value: unknown): string | undefined {
	return stringValues(value)[0];
}

function stringValues(value: unknown): string[] {
	if (typeof value === "string") {
		const normalized = normalizeText(value);
		return normalized === undefined ? [] : [normalized];
	}
	if (!Array.isArray(value)) return [];
	return value.flatMap((item) => stringValues(item));
}

function arrayValues(value: unknown): unknown[] {
	return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

function authorNames(value: unknown): string[] {
	const names: string[] = [];
	for (const author of arrayValues(value)) {
		if (typeof author === "string") {
			const normalized = normalizeText(author);
			if (normalized !== undefined) names.push(normalized);
		} else if (isRecord(author)) {
			const name = firstString(author.name);
			if (name !== undefined) names.push(name);
		}
	}
	return names;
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

interface VisibleBodyFacts {
	textLength: number;
	hasMedia: boolean;
}

function visibleBodyFacts(body: Element): VisibleBodyFacts {
	let textLength = 0;
	let hasMedia = false;
	let previousWhitespace = true;
	const pending: Node[] = [...body.childNodes];
	while (textLength < 160) {
		const node = pending.pop();
		if (node === undefined) break;
		if (node.nodeType === 3) {
			const value = node.nodeValue ?? "";
			for (let index = 0; index < value.length && textLength < 160; index += 1) {
				const whitespace = /\s/u.test(value[index] ?? "");
				if (!whitespace || !previousWhitespace) textLength += 1;
				previousWhitespace = whitespace;
			}
			continue;
		}
		if (node.nodeType !== 1) continue;
		const element = node as Element;
		if (["script", "style", "template", "noscript"].includes(element.localName)) continue;
		if (["img", "picture", "video", "audio"].includes(element.localName)) hasMedia = true;
		for (const child of element.childNodes) pending.push(child);
	}
	return { textLength: previousWhitespace && textLength > 0 ? textLength - 1 : textLength, hasMedia };
}

function collectDomPresence(document: Document): DomPresence {
	const presence: DomPresence = {
		article: false,
		video: false,
		audio: false,
		image: false,
		iframe: false,
		externalScript: false,
	};
	for (const element of document.querySelectorAll(
		'article, [itemprop="articleBody"], video, audio, picture, img, iframe, script[src]',
	)) {
		const tag = element.localName;
		if (tag === "article" || element.getAttribute("itemprop") === "articleBody") presence.article = true;
		if (tag === "video") presence.video = true;
		else if (tag === "audio") presence.audio = true;
		else if (tag === "picture" || tag === "img") presence.image = true;
		else if (tag === "iframe") presence.iframe = true;
		else if (tag === "script") presence.externalScript = true;
	}
	return presence;
}
