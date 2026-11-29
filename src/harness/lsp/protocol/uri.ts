import path from "node:path";
import { relativePathWithin } from "../../filesystem/kernel/access-policy.ts";
import { fileURLToPath, pathToFileURL } from "node:url";

/** 工作区根已经规范化。远端 POSIX 路径不含 Windows 盘符或 UNC 前缀。 */
export function lspPaths(root: string) { return root.startsWith("/") ? path.posix : path; }

export function pathToFileUri(filePath: string): string {
	const paths = lspPaths(filePath);
	return pathToFileURL(paths.resolve(filePath), { windows: paths.sep === "\\" }).toString();
}

/** 将 file URI 转回本地路径；非 file URI 返回 undefined。 */
export function fileUriToPath(uri: string, root: string): string | undefined {
	try {
		const url = new URL(uri);
		if (url.protocol !== "file:") return undefined;
		return fileURLToPath(url, { windows: lspPaths(root).sep === "\\" });
	} catch {
		return undefined;
	}
}

export function workspaceRelativePath(workspaceRoot: string, filePath: string): string | undefined {
	return relativePathWithin(workspaceRoot, filePath, lspPaths(workspaceRoot));
}
