import { statSync, type Dirent } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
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
interface SummarySlot { version: string; value?: IndexedSession }
export type SessionSummaryCache = Map<string, SummarySlot>;
interface IndexOptions { cache?: SessionSummaryCache; read?: typeof readSessionFile }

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
			// 独立复制截断的 UTF-16 片段，避免缓存标题时保留整条用户消息。
			if (title.length >= 160) return Buffer.from(title.slice(0, 160), "utf16le").toString("utf16le");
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

interface HistoryDirectory { directory: string; remote: boolean; linked: boolean }

async function historyDirectories(root: string, remote: boolean): Promise<HistoryDirectory[]> {
	const children = await directories(root);
	if (!children.length) return [];
	let linked: boolean;
	try { linked = (await lstat(root)).isSymbolicLink(); }
	catch (error) { if (missing(error)) return []; throw error; }
	if (!remote) return children.filter(entry => entry.isDirectory() || entry.isSymbolicLink())
		.map(entry => ({ directory: path.join(root, entry.name), remote, linked: linked || entry.isSymbolicLink() }));
	const hosts = children.filter(entry => entry.isDirectory());
	const groups = await finishAll(hosts.map(async host => {
		const parent = path.join(root, host.name);
		return (await directories(parent))
			.filter(entry => entry.isDirectory() && entry.name.startsWith("--"))
			.map(entry => ({ directory: path.join(parent, entry.name), remote, linked }));
	}));
	return groups.flat();
}

async function historyFiles({ directory, remote, linked }: HistoryDirectory) {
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
	return names.map(entry => ({ file: path.join(directory, entry.name), workspace, linked: linked || entry.isSymbolicLink() }));
}

/** 始终枚举磁盘并复核文件版本。只为当前范围解析摘要，其他工作区在文件头结束读取。 */
export function readSessionIndex(workspaces?: undefined, signal?: AbortSignal, options?: IndexOptions): Promise<(IndexedSession & { summary: SessionInfo })[]>;
export function readSessionIndex(workspaces?: readonly string[], signal?: AbortSignal, options?: IndexOptions): Promise<IndexedSession[]>;
export async function readSessionIndex(
	workspaces?: readonly string[], signal?: AbortSignal,
	{ cache, read = readSessionFile }: IndexOptions = {},
) {
	signal?.throwIfAborted();
	const scope = workspaces === undefined ? undefined : new Set(workspaces);
	const limit = pLimit(10);
	const groups = await finishAll([
		historyDirectories(getSessionsDir(), false), ...remoteHistoryRoots().map(root => historyDirectories(root, true)),
	]);
	const files = (await finishAll(groups.flat().map(dir => limit(historyFiles, dir)))).flat();
	signal?.throwIfAborted();
	const values = await finishAll(files.map(({ file, workspace, linked }) => limit(async () => {
		try {
			signal?.throwIfAborted();
			const metadata = await stat(file, { bigint: true });
			signal?.throwIfAborted();
			if (!metadata.isFile()) return null;
			let slot: SummarySlot | undefined;
			// 链接可能在 stat 和打开文件之间改指，不能用前一个目标的版本缓存后一个目标的内容。
			if (cache && !linked) {
				slot = cache.get(file);
				const { dev, ino, size, mtimeNs, ctimeNs } = metadata;
				const version = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}:${workspace ?? ""}`;
				if (slot?.version !== version) {
					slot = { version };
					cache.set(file, slot);
				}
				const known = slot.value;
				if (known && scope && !scope.has(known.cwd)) return known.summary ? { ...known, summary: undefined } : known;
				if (known?.summary) return known;
			}
			const value = await summary(file, Number(metadata.mtimeNs) / 1e6, scope, signal, read, workspace);
			// 替换或失效后旧读取只写回旧槽，并发读取的文件头不能覆盖完整摘要。
			if (slot && value && !slot.value?.summary) slot.value = value;
			return value;
		} catch (error) { if (missing(error)) return null; throw error; }
	})));
	return values.filter(value => value !== null);
}

export function sessionSummaries(entries: readonly IndexedSession[]): SessionInfo[] {
	const sessions: SessionInfo[] = [];
	for (const entry of entries) if (entry.summary) sessions.push(entry.summary);
	return sessions.sort((a, b) => b.modified.localeCompare(a.modified));
}

export async function readSessionPaths(cwd?: string): Promise<Set<string>> {
	const entries = await readSessionIndex([]);
	const files = cwd === undefined ? entries : entries.filter(entry => entry.cwd === cwd).sort((a, b) => b.mtime - a.mtime);
	return new Set(files.map(file => file.path));
}
