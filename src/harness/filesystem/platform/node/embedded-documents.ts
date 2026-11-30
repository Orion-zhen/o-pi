import path from "node:path";
import { installationRoot, packaging } from "../../../runtime/paths.ts";
import { NativeFileSystemError } from "../../contracts/native.ts";
import { relativePathWithin } from "../../kernel/access-policy.ts";

declare const Bun: { readonly embeddedFiles: readonly (Blob & { readonly name: string })[] };
let documents: Map<string, Blob | null> | undefined;

// 只为二进制实际携带的文档和上级目录提供规范路径，不按前缀放行宿主文件。
function indexDocuments(root: string) {
	const entries = new Map<string, Blob | null>();
	for (const file of Bun.embeddedFiles) {
		const name = file.name.split(path.sep).join("/");
		if (!/^(?:README\.md$|docs\/|pi\/(?:README\.md$|CHANGELOG\.md$|docs\/|examples\/))/.test(name)) continue;
		const absolute = path.join(root, name);
		entries.set(absolute, file);
		for (let dir = path.dirname(absolute); dir !== root && !entries.has(dir); dir = path.dirname(dir)) entries.set(dir, null);
	}
	return entries;
}

export function embeddedDocument(pathname: string): Blob | null | undefined {
	if (packaging !== "binary") return undefined;
	const root = installationRoot();
	if (!pathname.startsWith(root + path.sep)) return undefined;
	return (documents ??= indexDocuments(root)).get(pathname);
}

export function requireWritablePath(pathname: string, operation: string): void {
	if (packaging === "binary" && relativePathWithin(installationRoot(), pathname, path) !== undefined) throw new NativeFileSystemError("access-denied", operation, pathname);
}
