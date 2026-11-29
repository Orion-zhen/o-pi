import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { relativePathWithin } from "../../filesystem/kernel/access-policy.ts";

export function pathToFileUri(filePath: string): string {
	return pathToFileURL(filePath).href;
}

/** 语言服务器可返回非文件 URI 或无效的转义。 */
export function fileUriToPath(uri: string): string | undefined {
	try {
		return fileURLToPath(uri);
	} catch {
		return undefined;
	}
}

export function workspaceRelativePath(root: string, filePath: string): string | undefined {
	return relativePathWithin(root, filePath, path);
}
