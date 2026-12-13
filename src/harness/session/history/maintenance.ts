import path from "node:path";
import { lstat, realpath, unlink } from "node:fs/promises";
import { within } from "../../platform/storage/paths.ts";
import { historyRoot } from "./location.ts";
import { readSessionPaths } from "./catalog.ts";

/** 历史修改仅接受共享目录中的普通文件，返回身份信息供并发修改检查。 */
async function inspectHistoryFile(file: string) {
	const root = await realpath(historyRoot(path.dirname(file)));
	const parent = await realpath(path.dirname(file));
	if (!within(root, parent)) throw new Error("会话文件位于共享历史目录之外。");
	const info = await lstat(file, { bigint: true });
	if (!info.isFile()) throw new Error("只允许修改普通会话文件，不允许符号链接。");
	return { parent, dev: info.dev, ino: info.ino, size: info.size, mtime: info.mtimeNs, ctime: info.ctimeNs };
}

export async function assertWritableHistoryFile(file: string): Promise<void> {
	if (!(await readSessionPaths()).has(file)) throw new Error("历史记录已不存在，请刷新列表。");
	await inspectHistoryFile(file);
}

// 整批验证后再删除，宿主登记但尚未落盘的会话只需释放。
export async function prepareSessionDeletion(files: string[], registeredFiles: ReadonlySet<string>) {
	const indexed = await readSessionPaths();
	const targets: { file: string; stamp: Awaited<ReturnType<typeof inspectHistoryFile>> }[] = [];
	for (const file of files) {
		if (indexed.has(file)) {
			targets.push({ file, stamp: await inspectHistoryFile(file) });
			continue;
		}
		if (!registeredFiles.has(file)) throw new Error("历史记录已不存在，请刷新列表。");
		const exists = await lstat(file).catch((error: unknown) => {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
			throw error;
		});
		if (exists) throw new Error("当前会话不在共享历史目录中，不能通过此入口删除。");
	}
	return {
		async verify() {
			const latestPaths = await readSessionPaths();
			if (files.some((file) => indexed.has(file) !== latestPaths.has(file)))
				throw new Error("历史记录已变更，请重新确认删除。");
			for (const { file, stamp } of targets) {
				const latest = await inspectHistoryFile(file);
				if (latest.parent !== stamp.parent || latest.dev !== stamp.dev || latest.ino !== stamp.ino ||
					latest.size !== stamp.size || latest.mtime !== stamp.mtime || latest.ctime !== stamp.ctime)
					throw new Error("会话已被修改，请重新确认删除。");
			}
		},
		async remove(removed: (file: string) => void) {
			for (const { file, stamp } of targets) {
				// 关闭当前会话可追加记录，此处只复核文件身份和目录边界。
				const latest = await inspectHistoryFile(file);
				if (latest.parent !== stamp.parent || latest.dev !== stamp.dev || latest.ino !== stamp.ino)
					throw new Error("会话文件已被替换，删除已停止。");
				await unlink(file);
				removed(file);
			}
			for (const file of files) if (!indexed.has(file)) removed(file);
		},
	};
}
