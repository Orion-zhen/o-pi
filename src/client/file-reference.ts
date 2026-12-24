import { canReferenceFile } from "../protocol/workspace.ts";

export const trailingFileReference = /(?<!\S)@(?:"[^"\r\n]*|'[^'\r\n]*|[^\s'"]*)$/u;

export function parseFileReference(text: string) {
	const raw = trailingFileReference.exec(text)?.[0];
	if (raw) return { raw, prefix: raw.replace(/^@["']?/, "") };
}

function formatReference(path: string, directory: boolean): string {
	const quote = /[\s'"]/.test(path) ? (path.includes('"') ? "'" : '"') : "";
	return `@${quote}${path}${directory ? "" : quote + " "}`;
}

export function completeFileReference(path: string) {
	return formatReference(path, path.endsWith("/"));
}

export function fileReference(path: string) {
	if (!canReferenceFile(path)) throw new Error("此文件名不能表示为 @ 引用。");
	return formatReference(path, false);
}
