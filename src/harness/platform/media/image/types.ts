export const INLINE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export function isInlineImageMime(mime: string): mime is typeof INLINE_IMAGE_TYPES[number] {
	return INLINE_IMAGE_TYPES.some(type => type === mime);
}
