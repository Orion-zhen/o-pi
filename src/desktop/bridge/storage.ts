import { app, session } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";
import pLimit from "p-limit";
import { arr, compile, str } from "@earendil-works/pi-schema";
import type { StorageEntry, StorageGroup } from "../../protocol/storage.ts";
import { inspectStorageTree, missingStorage, removeStorageTree, verifyStorageTree } from "../../harness/platform/storage/tree.ts";
import type { DesktopDiagnostics } from "../diagnostics/recorder.ts";

type Clear = () => Promise<void>;
const isSelection = compile(arr(str(), { minItems: 1, maxItems: 2, uniqueItems: true })).check;

/** Chromium 缓存交给 Electron 清理，不直接删除正在使用的浏览器数据目录。 */
export class DesktopStorage {
	private targets = new Map<string, Clear>();
	private readonly run = pLimit(1);
	constructor(private readonly diagnostics: DesktopDiagnostics) {}

	read(): Promise<StorageGroup> {
		return this.run(async () => {
			const root = app.getPath("sessionData");
			const bytes = await session.defaultSession.getCacheSize();
			const cache: StorageEntry = { id: randomUUID(), name: "浏览器 HTTP 缓存", path: root, bytes, files: null, modified: 0, blocked: null };
			const group: StorageGroup = {
				id: "desktop", title: "Desktop 缓存与日志",
				paths: [root, path.dirname(this.diagnostics.file)], entries: [cache], error: null,
			};
			const targets = new Map<string, Clear>([[cache.id, () => session.defaultSession.clearCache()]]);
			for (const file of [this.diagnostics.file, this.diagnostics.archiveFile]) {
				try {
					const tree = await inspectStorageTree(path.dirname(file), file);
					const entry: StorageEntry = {
						id: randomUUID(), name: path.basename(file), path: file, bytes: tree.bytes, files: tree.files, modified: tree.modified,
						blocked: file === this.diagnostics.file ? "当前 GUI 诊断日志" : tree.blocked,
					};
					group.entries.push(entry);
					if (!entry.blocked) targets.set(entry.id, () => this.diagnostics.manageFiles(async () => {
						removeStorageTree(await verifyStorageTree(tree, "诊断日志已轮转，请刷新后重新确认。"));
					}));
				} catch (error) {
					if (!missingStorage(error)) group.error = error instanceof Error ? error.message : String(error);
				}
			}
			this.targets = targets;
			return group;
		});
	}
	clear(value: unknown): Promise<void> {
		return this.run(async () => {
			if (!isSelection(value)) throw new Error("无效 Desktop 存储条目。");
			const targets = value.map(id => {
				const clear = this.targets.get(id);
				if (!clear) throw new Error("Desktop 存储列表已更新，请刷新。");
				return { id, clear };
			});
			for (const { id, clear } of targets) {
				await clear();
				this.targets.delete(id);
			}
		});
	}
}
