import { statSync, type Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { getSessionsDir } from "../../../harness/storage/sdk-paths.ts";
import pLimit from "p-limit";
import type { GuiSessionInfo } from "../../shared/protocol/state.ts";
import { historyWorkspace, remoteHistoryRoots, storedWorkspace } from "../workspace/location.ts";
import { readSessionFile } from "./session-reader.ts";

const missing = (error: unknown) => error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
async function directories(root: string): Promise<Dirent[]> {
	try { return await readdir(root, { withFileTypes: true }); }
	catch (error) { if (missing(error)) return []; throw error; }
}
interface IndexedSession { path: string; cwd: string; mtime: number; summary: GuiSessionInfo | undefined }

async function finishAll<T>(tasks: Promise<T>[]): Promise<T[]> {
	const results = await Promise.allSettled(tasks);
	return results.map((result) => {
		if (result.status === "rejected") throw result.reason;
		return result.value;
	});
}

async function summary(file: string, mtime: number, scope: ReadonlySet<string> | undefined, signal: AbortSignal | undefined, read: typeof readSessionFile, remote: string | undefined): Promise<IndexedSession | null> {
	let cwd: string | undefined;
	let created = mtime;
	let modified = 0;
	let name = "";
	let first = "";
	let text = "";
	let block = "";
	let blocks = 0;
	await read(file, {
		start() { text = ""; blocks = 0; },
		textStart() { block = ""; },
		text(chunk) { if (!first && block.length < 160) block = (block + chunk.replace(/\s+/g, " ")).replace(/ {2,}/g, " ").slice(0, 160); },
		textEnd(type) { if (type === "text") text = (text + (blocks++ ? " " : "") + block).replace(/ {2,}/g, " ").slice(0, 160); },
		record(entry) {
			if (cwd === undefined) {
				if (entry.type !== "session") return true;
				cwd = historyWorkspace(path.dirname(file), entry.cwd, remote);
				if (cwd === undefined) return true;
				const time = Date.parse(entry.timestamp);
				if (Number.isFinite(time)) created = time;
				return scope !== undefined && !scope.has(cwd);
			}
			if (entry.type === "session_info") name = entry.name.trim();
			if (entry.type !== "message" || entry.role !== "user" && entry.role !== "assistant") return false;
			const time = entry.messageTimestamp ?? Date.parse(entry.timestamp);
			if (Number.isFinite(time)) modified = Math.max(modified, time);
			if (!first && entry.role === "user") first = text;
			return false;
		},
	}, signal);
	return cwd === undefined ? null : {
		path: file, cwd, mtime,
		summary: scope !== undefined && !scope.has(cwd) ? undefined
			: { path: file, cwd, title: name || first || "(no messages)", modified: new Date(modified || created).toISOString() },
	};
}

/** 每次直读磁盘。只解析请求工作区的摘要，其他工作区在文件头结束读取。 */
export async function readSessionIndex(workspaces?: readonly string[], signal?: AbortSignal, read = readSessionFile) {
	signal?.throwIfAborted();
	const scope = workspaces === undefined ? undefined : new Set(workspaces);
	const root = getSessionsDir();
	const limit = pLimit(10);
	const local = (await directories(root)).filter(e => e.isDirectory() || e.isSymbolicLink()).map(e => path.join(root, e.name));
	const remote = new Set((await finishAll(remoteHistoryRoots().map(async root => {
		const hosts = (await directories(root)).filter(e => e.isDirectory());
		return (await finishAll(hosts.map(async host => {
			const parent = path.join(root, host.name);
			return (await directories(parent)).filter(e => e.isDirectory() && e.name.startsWith("--")).map(e => path.join(parent, e.name));
		}))).flat();
	}))).flat());
	const files = (await finishAll([...local, ...remote].map(directory => limit(async () => {
		const isRemote = remote.has(directory);
		const names = (await directories(directory)).filter(e => e.name.endsWith(".jsonl") && (e.isFile() || !isRemote && e.isSymbolicLink()));
		let workspace: string | undefined;
		if (isRemote && names.length) {
			try { workspace = storedWorkspace(directory); }
			catch (error) {
				if (missing(error) && !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return [];
				throw error;
			}
		}
		return names.map(e => ({ file: path.join(directory, e.name), workspace }));
	})))).flat();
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
