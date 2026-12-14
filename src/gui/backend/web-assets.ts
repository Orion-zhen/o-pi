import { readFile, stat } from "node:fs/promises";

// Vite 的默认文件名是 assets/<name>-<hash:8>.<ext>。
export const hashedAsset = /^assets\/[^/\\]+-[\w-]{8}\.(?:js|css)$/;

export function assetEncodings(header = "") {
	let gzip: number | undefined;
	let wildcard: number | undefined;
	let identity: number | undefined;
	for (const item of header.toLowerCase().split(",")) {
		const [encoding, q = "1"] = item.trim().split(/\s*;\s*q\s*=\s*/);
		if (encoding === "gzip") gzip = Number(q);
		if (encoding === "*") wildcard = Number(q);
		if (encoding === "identity") identity = Number(q);
	}
	const quality = gzip ?? wildcard ?? 0;
	return {
		preferGzip: quality > 0 && quality >= (identity ?? 0),
		allowIdentity: identity === undefined ? wildcard !== 0 : identity > 0,
	};
}

export async function readAsset(file: string, head: boolean) {
	try {
		if (head) {
			const info = await stat(file);
			return info.isFile() ? { size: info.size, data: undefined } : undefined;
		}
		const data = await readFile(file);
		return { size: data.length, data };
	} catch (error) {
		if (error instanceof Error && "code" in error && ["ENOENT", "EISDIR"].includes(String(error.code))) return undefined;
		throw error;
	}
}
