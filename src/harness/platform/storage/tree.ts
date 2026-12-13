import { lstat, readdir, realpath } from "node:fs/promises";
import { lstatSync, realpathSync, rmdirSync, unlinkSync, type BigIntStats } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { within } from "./paths.ts";

export const missingStorage = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";
const identity = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.mode}`;
const stamp = (info: BigIntStats) => `${identity(info)}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;

export interface StorageVersion {
	root: string;
	canonicalRoot: string;
	file: string;
	version: string;
}

export interface StorageTree extends StorageVersion {
	nodes: { file: string; stamp: string; directory: boolean }[];
	bytes: number;
	files: number;
	modified: number;
	blocked: string | null;
}

/** 只读元数据，不跟随条目中的符号链接，也不读取会话或凭据正文。 */
export async function inspectStorageTree(root: string, file: string, signal?: AbortSignal): Promise<StorageTree> {
	signal?.throwIfAborted();
	root = path.resolve(root);
	file = path.resolve(file);
	if (!within(root, file) || root === file) throw new Error("存储条目必须位于管理目录内。");
	const canonicalRoot = await realpath(root);
	const nodes: StorageTree["nodes"] = [];
	const hash = createHash("sha256");
	let bytes = 0, files = 0, modified = 0;
	let blocked: string | null = null;
	async function visit(target: string): Promise<void> {
		signal?.throwIfAborted();
		if (nodes.length >= 50_000) throw new Error("条目超过 50000 个文件或目录，请在文件管理器中处理。");
		const parent = path.dirname(target);
		if (await realpath(parent) !== path.join(canonicalRoot, path.relative(root, parent))) throw new Error("目录包含符号链接或已被替换。");
		const info = await lstat(target, { bigint: true });
		const directory = info.isDirectory();
		const version = stamp(info);
		nodes.push({ file: target, stamp: directory ? identity(info) : version, directory });
		hash.update(target).update(version);
		modified = Math.max(modified, Number(info.mtimeMs));
		if (typeof process.getuid === "function" && info.uid !== BigInt(process.getuid())) {
			blocked = "包含不属于当前用户的内容";
			return;
		}
		if (directory) {
			for (const name of (await readdir(target)).sort()) await visit(path.join(target, name));
		} else if (info.isFile()) {
			bytes += Number(info.size);
			files++;
		} else blocked = "包含符号链接或特殊文件，不支持清理";
	}
	await visit(file);
	signal?.throwIfAborted();
	return { root, canonicalRoot, file, nodes, version: hash.digest("hex"), bytes, files, modified, blocked };
}

export async function verifyStorageTree(expected: StorageVersion, message: string, signal?: AbortSignal): Promise<StorageTree> {
	const latest = await inspectStorageTree(expected.root, expected.file, signal);
	if (latest.canonicalRoot !== expected.canonicalRoot || latest.version !== expected.version) throw new Error(message);
	return latest;
}

/** 逐项删除已确认的节点，不递归删除未知文件。检查与提交之间不让出事件循环。 */
export function removeStorageTree(tree: StorageTree): void {
	if (tree.blocked) throw new Error(tree.blocked);
	if (realpathSync(tree.root) !== tree.canonicalRoot) throw new Error("存储目录已变更，请刷新。");
	for (const node of tree.nodes.toReversed()) {
		const parent = path.dirname(node.file);
		if (realpathSync(parent) !== path.join(tree.canonicalRoot, path.relative(tree.root, parent))) throw new Error("存储目录已被替换，删除已停止。");
		const info = lstatSync(node.file, { bigint: true });
		// 删除子项会改变目录时间，因此目录只核对身份，rmdir 拒绝删除新增内容。
		if ((node.directory ? identity(info) : stamp(info)) !== node.stamp) throw new Error("存储条目已被修改，删除已停止。");
		if (node.directory) rmdirSync(node.file);
		else unlinkSync(node.file);
	}
}

export async function storageChildren(root: string, accept: (name: string) => boolean): Promise<string[]> {
	try { return (await readdir(root)).filter(accept).map((name) => path.join(root, name)); }
	catch (error) { if (missingStorage(error)) return []; throw error; }
}
