export function isHttpLoopback(url: URL): boolean {
	return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

export function isSecureHttpUrl(url: URL): boolean {
	return url.protocol === "https:" || isHttpLoopback(url);
}

// 回调地址已单独校验为本机回环地址，这里只检查 Pi 的 CIMD 额外限制。
export function isClientMetadataDocumentCallback(callback: string | URL | undefined): boolean {
	if (callback === undefined) return true;
	const url = typeof callback === "string" ? new URL(callback) : callback;
	return url.hostname !== "[::1]" && url.pathname === "/callback";
}
