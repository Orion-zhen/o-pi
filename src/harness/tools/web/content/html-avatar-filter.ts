import { normalizeText, positiveDimension, schemaType } from "./html-values.ts";

const PROFILE_ROUTE_ROOTS = new Set([
	"author",
	"authors",
	"member",
	"members",
	"people",
	"profile",
	"profiles",
	"u",
	"user",
	"users",
]);
const EXPLICIT_AVATAR_ROLES = new Set(["avatar", "headshot", "u-photo", "userpic"]);
const AVATAR_CONTAINER_ROLES = new Set(["container", "image", "img", "photo", "picture", "wrapper"]);
const IDENTITY_TOKENS = new Set(["account", "author", "member", "profile", "user"]);
const IMAGE_TOKENS = new Set(["avatar", "headshot", "image", "photo", "picture", "portrait", "userpic"]);
const ACCESSIBLE_AVATAR_TOKENS = new Set(["avatar", "headshot", "userpic", "头像", "頭像", "アバター"]);
const MAX_PORTRAIT_EDGE = 512;
const MAX_PROFILE_LINK_SCOPE_DEPTH = 3;

/** Remove avatar media before HTML is converted to Markdown. */
export function removeAvatarImages(root: Document | Element): void {
	const isAvatar = createAvatarClassifier();
	const avatars = [...root.querySelectorAll("img")].filter(isAvatar);
	for (const image of avatars) {
		const imageLink = image.closest("a[href]");
		const removeImageLink = imageLink !== null && hasOnlyImageContent(imageLink, image);
		const picture = image.closest("picture");
		if (picture !== null && picture.querySelectorAll("img").length === 1) picture.remove();
		else image.remove();
		if (removeImageLink) imageLink.remove();
	}
}

/** 同一 DOM 快照的 img 共用文本链接索引，图片 URL 不参与头像判断。 */
export function createAvatarClassifier(baseUrl?: string): (image: HTMLImageElement) => boolean {
	const textLinks = new WeakMap<Element, ReadonlySet<string>>();
	return (image) => isAvatarImage(image, baseUrl, textLinks);
}

function isAvatarImage(image: HTMLImageElement, baseUrl: string | undefined, textLinks: WeakMap<Element, ReadonlySet<string>>): boolean {
	const link = image.closest("a[href]");
	const imageOnlyLink = link !== null && hasOnlyImageContent(link, image);
	const avatarRole = hasAvatarRoleAttribute(image);
	if (avatarRole && (link === null || imageOnlyLink)) return true;
	if (hasStructuredAuthorContext(image) && (imageOnlyLink || avatarRole || hasCompactPortraitGeometry(image))) return true;
	return imageOnlyLink && isProfileDestination(link.getAttribute("href"), baseUrl)
		&& (hasCompactPortraitGeometry(image) || hasAccessibleAvatarLabel(image)
			|| hasNearbyTextLinkToSameTarget(link, baseUrl, textLinks));
}

function hasStructuredAuthorContext(image: Element): boolean {
	const photo = attributeTokens(image.getAttribute("class")).has("u-photo");
	for (let current: Element | null = image; current; current = current.parentElement) {
		const rel = attributeTokens(current.getAttribute("rel"));
		if (rel.has("author") || rel.has("me")) return true;
		if (attributeTokens(current.getAttribute("itemprop")).has("author")) return true;
		for (const itemType of whitespaceTokens(current.getAttribute("itemtype"))) {
			if (schemaType(itemType) === "person") return true;
		}
		if (photo && attributeTokens(current.getAttribute("class")).has("h-card")) return true;
	}
	return false;
}

function hasAvatarRoleAttribute(image: Element): boolean {
	for (const node of [image, image.closest("picture"), image.parentElement]) {
		if (!node) continue;
		let identity = false;
		let imageRole = false;
		for (const name of ["id", "class", "name", "slot", "part", "data-testid", "data-role"]) {
			const value = node.getAttribute(name);
			if (!value) continue;
			if (whitespaceTokens(value).some(isExplicitAvatarRole)) return true;
			for (const token of attributeTokens(value)) {
				if (token === "userpic" || token === "headshot") return true;
				identity ||= IDENTITY_TOKENS.has(token);
				imageRole ||= IMAGE_TOKENS.has(token);
			}
			if (identity && imageRole) return true;
		}
	}
	return false;
}

function isExplicitAvatarRole(role: string): boolean {
	const value = role.normalize("NFKC").toLowerCase();
	if (EXPLICIT_AVATAR_ROLES.has(value)) return true;
	const tokens = [...attributeTokens(value)];
	const first = tokens[0];
	const last = tokens.at(-1);
	if (last === "avatar" || last === "headshot" || last === "userpic") return true;
	return first === "avatar" && tokens[1] !== undefined && AVATAR_CONTAINER_ROLES.has(tokens[1]);
}

function hasAccessibleAvatarLabel(image: Element): boolean {
	return ["alt", "aria-label"].some(name =>
		[...attributeTokens(image.getAttribute(name))].some(token => ACCESSIBLE_AVATAR_TOKENS.has(token)));
}

function hasOnlyImageContent(link: Element, image: Element): boolean {
	const images = link.querySelectorAll("img");
	if (images.length !== 1 || images[0] !== image) return false;
	if (normalizeText(link.textContent)) return false;
	return link.querySelector("video, audio, svg, canvas") === null;
}

function hasNearbyTextLinkToSameTarget(
	imageLink: Element,
	baseUrl: string | undefined,
	textLinks: WeakMap<Element, ReadonlySet<string>>,
): boolean {
	const target = normalizedLinkTarget(imageLink.getAttribute("href"), baseUrl);
	if (target === undefined) return false;
	let scope = imageLink.parentElement;
	for (let depth = 0; scope !== null && depth < MAX_PROFILE_LINK_SCOPE_DEPTH; depth += 1) {
		let targets = textLinks.get(scope);
		if (targets === undefined) {
			const indexed = new Set<string>();
			for (const candidate of scope.querySelectorAll("a[href]")) {
				if (candidate.querySelector("img, picture, video, svg") !== null
					|| !normalizeText(candidate.textContent)) continue;
				const href = normalizedLinkTarget(candidate.getAttribute("href"), baseUrl);
				if (href !== undefined) indexed.add(href);
			}
			targets = indexed;
			textLinks.set(scope, targets);
		}
		if (targets.has(target)) return true;
		if (scope.matches("article, main, body")) break;
		scope = scope.parentElement;
	}
	return false;
}

function isProfileDestination(value: string | null, baseUrl: string | undefined): boolean {
	const url = parseUrl(value, baseUrl);
	if (url === undefined) return false;
	const segments = url.pathname.split("/").filter(Boolean);
	if (!segments[0]) return false;
	const first = safeDecode(segments[0]).normalize("NFKC").toLowerCase();
	if (first.startsWith("@") && first.length > 1) return true;
	if (!PROFILE_ROUTE_ROOTS.has(first)) return false;
	return segments.length >= 2 || url.searchParams.has("id") || url.searchParams.has("user");
}

function normalizedLinkTarget(value: string | null, baseUrl: string | undefined): string | undefined {
	const url = parseUrl(value, baseUrl);
	if (url === undefined) return undefined;
	url.hash = "";
	url.search = "";
	url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
	return url.toString();
}

function parseUrl(value: string | null, baseUrl: string | undefined) {
	return value?.trim() ? URL.parse(value, baseUrl) ?? undefined : undefined;
}

function hasCompactPortraitGeometry(image: Element): boolean {
	const width = dimension(image, "width");
	const height = dimension(image, "height");
	if (width === undefined || height === undefined) return false;
	const largest = Math.max(width, height);
	const ratio = width / height;
	return largest <= MAX_PORTRAIT_EDGE && ratio >= 0.7 && ratio <= 1.43;
}

function dimension(image: Element, name: "width" | "height"): number | undefined {
	const attribute = positiveDimension(image.getAttribute(name));
	if (attribute !== undefined) return attribute;
	const style = image.getAttribute("style");
	if (style === null) return undefined;
	const match = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*(\\d+(?:\\.\\d+)?)px(?:\\s*!important)?\\s*(?:;|$)`, "iu").exec(style);
	return positiveDimension(match?.[1] ?? null);
}

function attributeTokens(value: string | null): Set<string> {
	return new Set(
		(value ?? "")
			.normalize("NFKC")
			.replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2")
			.toLowerCase()
			.split(/[^\p{L}\p{N}]+/u)
			.filter((token) => token.length > 0),
	);
}

function whitespaceTokens(value: string | null): string[] {
	return (value ?? "").trim().split(/\s+/u).filter((token) => token.length > 0);
}

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}
