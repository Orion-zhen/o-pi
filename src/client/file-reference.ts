import { canReferenceFile } from "../protocol/workspace.ts";

export const trailingFileReference = /(?<!\S)@(?:"[^"\r\n]*|'[^'\r\n]*|[^\s'"]*)$/u;

export function fileReference(path: string, continueDirectory = false): string {
	if (!canReferenceFile(path)) throw new Error("此文件名不能表示为 @ 引用。");
	const quote = /[\s'"]/.test(path) ? (path.includes('"') ? "'" : '"') : "";
	return `@${quote}${path}${continueDirectory ? "" : quote + " "}`;
}
