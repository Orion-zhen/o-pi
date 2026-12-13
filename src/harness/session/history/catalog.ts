import { statSync, type Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { getSessionsDir } from "../../platform/storage/agent-paths.ts";
import pLimit from "p-limit";
import type { SessionInfo } from "./types.ts";
import { historyWorkspace, remoteHistoryRoots, storedWorkspace } from "./location.ts";
import { readSessionFile } from "./summary-reader.ts";

const missing = (error: unknown) => error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
async function directories(root: string): Promise<Dirent[]> {
	try { return await readdir(root, { withFileTypes: true }); }
	catch (error) { if (missing(error)) return []; throw error; }
}
interface IndexedSession { path: string; cwd: string; mtime: number; summary: SessionInfo | undefined }

async function finishAll<T>(tasks: Promise<T>[]): Promise<T[]> {
	const results = await Promise.allSettled(tasks);
	return results.map((result) => {
		if (result.status === "rejected") throw result.reason;
		return result.value;
	});
}

function messageTitle(blocks: Iterable<string>): string {
	let title = "";
	let separator = "";
	for (const text of blocks) {
		title += separator;
		for (let start = 0; start < text.length; start += 160) {
			title = (title + text.slice(start, start + 160)).replace(/\s+/g, " ");
			if (title.length >= 160) return title.slice(0, 160);
		}
		separator = title.endsWith(" ") ? "" : " ";
	}
	return title;
}

async function summary(file: string, mtime: number, scope: ReadonlySet<string> | undefined, signal: AbortSignal | undefined, read: typeof readSessionFile, remote: string | undefined): Promise<IndexedSession | null> {
	let cwd: string | undefined;
	let created: number | undefined;
	let modified = 0;
	let name = "";
	let first = "";
	await read(file, entry => {
		if (cwd === undefined) {
			if (entry.type !== "session") return true;
			cwd = historyWorkspace(path.dirname(file), entry.cwd, remote);
			if (cwd === undefined || scope && !scope.has(cwd)) return true;
			const time = Date.parse(entry.timestamp);
			created = Number.isFinite(time) ? time : mtime;
			return false;
		}
		if (entry.type === "session_info") name = entry.name.trim();
		if (entry.type === "message") {
			if (Number.isFinite(entry.timestamp)) modified = Math.max(modified, entry.timestamp);
			if (!first && entry.role === "user") first = messageTitle(entry.texts);
		}
		return false;
	}, signal);
	return cwd === undefined ? null : {
		path: file, cwd, mtime,
		summary: created === undefined ? undefined
			: { path: file, cwd, title: name || first || "(no messages)", modified: new Date(modified || created).toISOString() },
	};
}

async function remoteDirectories(root: string) {
	const hosts = (await directories(root)).filter(entry => entry.isDirectory());
	const groups = await finishAll(hosts.map(async host => {
		const parent = path.join(root, host.name);
		return (await directories(parent))
			.filter(entry => entry.isDirectory() && entry.name.startsWith("--"))
			.map(entry => ({ directory: path.join(parent, entry.name), remote: true }));
	}));
	return groups.flat();
}

async function historyFiles(directory: string, remote: boolean) {
	const names = (await directories(directory)).filter(entry => entry.name.endsWith(".jsonl")
		&& (entry.isFile() || !remote && entry.isSymbolicLink()));
	if (!names.length) return [];
	let workspace: string | undefined;
	if (remote) {
		try { workspace = storedWorkspace(directory); }
		catch (error) {
			// 可跳过刚被删除的目录。已有历史缺失归属记录时必须报告。
			if (missing(error) && !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return [];
			throw error;
		}
	}
	return names.map(entry => ({ file: path.join(directory, entry.name), workspace }));
}

/** 每次直读磁盘。只解析请求工作区的摘要，其他工作区在文件头结束读取。 */
export async function readSessionIndex(workspaces?: readonly string[], signal?: AbortSignal, read = readSessionFile) {
	signal?.throwIfAborted();
	const scope = workspaces === undefined ? undefined : new Set(workspaces);
	const root = getSessionsDir();
	const limit = pLimit(10);
	const local = (await directories(root)).filter(entry => entry.isDirectory() || entry.isSymbolicLink())
		.map(entry => ({ directory: path.join(root, entry.name), remote: false }));
	const remote = (await finishAll(remoteHistoryRoots().map(remoteDirectories))).flat();
	const files = (await finishAll([...local, ...remote].map(({ directory, remote }) => limit(historyFiles, directory, remote)))).flat();
	const values = await finishAll(files.map(({ file, workspace }) => limit(async () => {
		try {
			signal?.throwIfAborted();
			const metadata = await stat(file);
			return metadata.isFile() ? await summary(file, metadata.mtimeMs, scope, signal, read, workspace) : null;
		} catch (error) { if (missing(error)) return null; throw error; }
	})));
	return {
		files: values.filter((value) => value !== null).sort((a, b) => b.mtime - a.mtime).map(({ path, cwd }) => ({ path, cwd })),
		sessions: values.flatMap((value) => value?.summary ? [value.summary] : []).sort((a, b) => b.modified.localeCompare(a.modified)),
	};
}

export async function readSessionPaths(cwd?: string): Promise<Set<string>> {
	const { files } = await readSessionIndex([]);
	return new Set(files.filter((file) => cwd === undefined || file.cwd === cwd).map((file) => file.path));
}
