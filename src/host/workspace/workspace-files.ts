import path from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { isHeicMimeType } from "../../harness/platform/media/heic/types.ts";
import type { PreviewSource } from "../../harness/workspace/filesystem/contracts/native.ts";
import { isNativeError } from "../../harness/workspace/filesystem/kernel/native-error.ts";
import type { WorkspacePreview, WorkspaceEntry, WorkspaceGit } from "../../protocol/workspace.ts";
import type { Worktree } from "../../harness/workspace/worktree.ts";
import { gitOutput } from "./workspace-git.ts";
import { RESOURCE_BLOCK, type FileResource } from "./file-resource.ts";

const MAX_PREVIEW = 512 * 1024;

export async function listWorkspaceFiles(cwd: Worktree, name: string): Promise<WorkspaceEntry[]> {
	const directory = await cwd.workspacePath(name);
	const entries = await cwd.native.readdir(directory);
	return entries.filter((entry) => entry.name !== ".git").map((entry): WorkspaceEntry => ({
		path: path.posix.join(name, entry.name), name: entry.name,
		kind: entry.kind === "directory" || entry.kind === "symlink" ? entry.kind : "file",
	})).sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
}

export async function workspacePaths(tree: Worktree, signal: AbortSignal) {
	const result = await tree.worktreeGit(["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], signal);
	if (result.code === 0) return [...new Set(result.output.split("\0").filter(Boolean))];
	if (result.code !== 128 || !result.output.includes("not a git repository")) throw new Error(result.output.trim());
	const paths: string[] = [];
	const directories = [""];
	for (const directory of directories) {
		signal.throwIfAborted();
		const entries = await tree.native.readdir(tree.paths.join(tree.root, directory), { signal });
		for (const { name, kind } of entries) {
			if (name === ".git") continue;
			const relative = path.posix.join(directory, name);
			if (kind === "directory") directories.push(relative);
			else paths.push(relative);
		}
	}
	return paths;
}

async function previewBytes(handle: PreviewSource, signal: AbortSignal, prefix?: Buffer) {
	const buffer = Buffer.alloc(handle.size);
	let length = prefix?.copy(buffer) ?? 0;
	while (length < buffer.length) {
		signal.throwIfAborted();
		const chunk = await handle.read(length, Math.min(RESOURCE_BLOCK, buffer.length - length), signal);
		if (!chunk.length) throw new Error("文件在读取期间发生变化，请刷新预览。");
		buffer.set(chunk, length); length += chunk.length;
	}
	return buffer;
}

export async function readImageResource(tree: Worktree, resource: FileResource, signal: AbortSignal) {
	if (resource.size > 16 * 1024 * 1024) throw new Error("图片超过 16 MiB，未加载预览。");
	const { source } = await tree.openPreview(resource.path, signal);
	try {
		if (!source || source.version !== resource.version) throw new Error("文件已变化，请刷新预览。");
		return await previewBytes(source, signal);
	} finally { await source?.close(); }
}

async function previewContent(handle: PreviewSource | null, signal: AbortSignal): Promise<WorkspacePreview["content"]> {
	if (!handle) return { kind: "unavailable", reason: "仅支持预览普通文件。" };
	try {
		const prefix = Buffer.from(await handle.read(0, Math.min(8192, handle.size), signal));
		const type = await fileTypeFromBuffer(prefix);
		const svg = (!type || type.mime === "application/xml") && /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg[\s>]/i.test(prefix.toString("utf8"));
		const mime = svg ? "image/svg+xml" : type?.mime;
		if (mime && (isHeicMimeType(mime) || ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "application/pdf"].includes(mime)))
			return { kind: mime === "application/pdf" ? "pdf" : "image", mime, size: handle.size, version: handle.version };
		if (handle.size > MAX_PREVIEW) return { kind: "unavailable", reason: "文件超过 512 KiB，未加载预览。" };
		const buffer = await previewBytes(handle, signal, prefix);
		if (buffer.includes(0)) return { kind: "unavailable", reason: "二进制文件不支持文本预览。" };
		try { return { kind: "text", text: new TextDecoder("utf-8", { fatal: true }).decode(buffer) }; }
		catch { return { kind: "unavailable", reason: "文件不是 UTF-8 文本。" }; }
	} finally { await handle.close(); }
}

export async function previewWorkspaceFile(cwd: Worktree, name: string, signal: AbortSignal, gitStatus: () => Promise<WorkspaceGit | null>): Promise<WorkspacePreview> {
	const absolute = cwd.paths.isAbsolute(name);
	const file = await cwd.openPreview(name, signal).catch((error: unknown) => {
		if (absolute || !isNativeError(error, "not-found")) throw error;
		return { missing: error, external: false };
	});
	let diffError: string | undefined;
	const gitFailed = (error: unknown) => {
		signal.throwIfAborted();
		diffError = error instanceof Error ? error.message : String(error);
		return null;
	};
	const [content, git] = await Promise.all([
		"missing" in file ? { kind: "deleted" } as const : previewContent(file.source, signal),
		absolute || file.external ? null : gitStatus().catch(gitFailed),
	]);
	const change = git?.changes.find(item => item.path === name);
	if ("missing" in file) {
		if (change?.status !== "D") throw file.missing;
		await cwd.checkDeletedPath(name, signal);
	}

	const diffs: WorkspacePreview["diffs"] = [];
	if (change?.status === "?" && content.kind === "text") {
		const lines = content.text.split("\n");
		if (lines.at(-1) === "") lines.pop();
		const header = `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n`;
		const hunk = lines.length ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}\n` : "";
		diffs.push({ title: "未跟踪", text: header + hunk });
	} else if (change && content.kind !== "image" && content.kind !== "pdf") {
		const names = change.originalPath ? [name, change.originalPath] : [name];
		const args = ["--no-ext-diff", "--no-textconv", "--no-color", "--", ...names];
		const result = await Promise.all([
			gitOutput(cwd, ["diff", "--cached", ...args], signal),
			gitOutput(cwd, ["diff", ...args], signal),
		]).catch(gitFailed);
		if (result?.[0]) diffs.push({ title: "已暂存", text: result[0] });
		if (result?.[1]) diffs.push({ title: "未暂存", text: result[1] });
	}
	signal.throwIfAborted();
	return { path: name, content, diffs, ...(diffError !== undefined && { diffError }) };
}
