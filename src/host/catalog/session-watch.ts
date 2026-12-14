import { mkdirSync, readdirSync, watch, type FSWatcher, type WatchListener } from "node:fs";
import path from "node:path";
import { remoteHistoryRoots } from "../../harness/session/history/location.ts";
import { getSessionsDir } from "../../harness/platform/storage/agent-paths.ts";

const missing = (error: unknown) => error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");

/** 父目录监听负责历史根目录的首次创建、删除和替换。 */
export function watchSessionDirectory(changed: (directory: string | null, file?: string) => void, reportError: (error: unknown) => void): () => void {
	const root = getSessionsDir();
	const parent = path.dirname(root);
	const roots = [root, ...remoteHistoryRoots()];
	const watchers = new Map<string, FSWatcher>();
	mkdirSync(parent, { recursive: true });

	function stop(directory: string) {
		watchers.get(directory)?.close();
		watchers.delete(directory);
	}

	function observe(directory: string, receive: WatchListener<string>, recursive = false) {
		stop(directory);
		try {
			const watcher = watch(directory, { recursive, persistent: false }, (event, name) => {
				if (watchers.get(directory) !== watcher) return;
				try { receive(event, name); }
				catch (error) { reportError(error); }
			});
			watcher.on("error", reportError);
			watchers.set(directory, watcher);
		} catch (error) { if (directory === parent || !missing(error)) throw error; }
	}

	// 本地需要单独跟踪链接到根目录外的工作区。
	function syncLocal(replaced: string | null) {
		const directories = new Set<string>();
		try {
			if (watchers.has(root)) {
				for (const entry of readdirSync(root, { withFileTypes: true })) {
					if (entry.isDirectory() || entry.isSymbolicLink()) directories.add(path.join(root, entry.name));
				}
			}
		} catch (error) { if (!missing(error)) throw error; }
		for (const dir of watchers.keys()) {
			if (path.dirname(dir) === root && (!replaced || !directories.has(dir) || path.basename(dir) === replaced)) stop(dir);
		}
		for (const dir of directories) {
			if (!watchers.has(dir)) observe(dir, (_, file) => {
				if (!file || file.endsWith(".jsonl")) changed(dir, file ?? undefined);
			});
		}
	}

	function connect(dir: string) {
		if (dir !== root) return observe(dir, (event, name) => {
			if (!name || event === "rename" && name.split(path.sep).length <= 2) changed(null);
			else if (name.endsWith(".jsonl")) changed(path.dirname(path.join(dir, name)), path.basename(name));
		}, true);
		observe(root, (_, name) => {
			syncLocal(name);
			changed(name ? path.join(root, name) : null);
		});
		syncLocal(null);
	}

	const close = () => { for (const dir of watchers.keys()) stop(dir); };
	try {
		observe(parent, (_, name) => {
			const affected = roots.filter(dir => !name || path.basename(dir) === name);
			if (!affected.length) return;
			affected.forEach(connect);
			changed(null);
		});
		roots.forEach(connect);
	} catch (error) { close(); throw error; }
	return close;
}
