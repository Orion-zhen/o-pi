import { appendFile, mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isRecord } from "../../harness/platform/record.ts";
import { userHistoryPath } from "../../harness/platform/storage/paths.ts";

export const USER_HISTORY_LIMIT = 100;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const COMPACT_TARGET_BYTES = 6 * 1024 * 1024;
const READ_BLOCK_BYTES = 64 * 1024;
const LOCK_RETRY_MS = 10;
const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_MS = 30_000;

interface UserHistoryAppend {
	cwd: string;
	session: string;
	text: string;
}

interface UserHistoryRecord extends UserHistoryAppend {
	timestamp: string;
}

/** 单文件 JSONL 历史；追加和压缩在进程内串行，并用短期目录锁协调多个 Pi 进程。 */
export class UserHistoryStore {
	private readonly filePath = userHistoryPath();
	private writeTail: Promise<void> = Promise.resolve();

	async load(cwd: string): Promise<string[]> {
		const directory = path.resolve(cwd);
		const recent = new Set<string>();
		try {
			for await (const record of historyFromEnd(this.filePath)) {
				if (path.resolve(record.cwd) !== directory) continue;
				recent.add(record.text);
				if (recent.size === USER_HISTORY_LIMIT) break;
			}
		} catch (error) {
			if (!isNodeError(error, "ENOENT")) throw error;
		}
		return [...recent].reverse();
	}

	append(entry: UserHistoryAppend): Promise<void> {
		if (Buffer.byteLength(entry.text) >= COMPACT_TARGET_BYTES) return Promise.resolve();
		const record: UserHistoryRecord = {
			timestamp: new Date().toISOString(),
			cwd: path.resolve(entry.cwd),
			session: entry.session,
			text: entry.text,
		};
		const line = `${JSON.stringify(record)}\n`;
		// 单条记录必须能独自放入压缩目标，避免追加后仍然超限。
		if (Buffer.byteLength(line) > COMPACT_TARGET_BYTES) return Promise.resolve();
		const operation = this.writeTail.then(() => this.appendRecord(line));
		this.writeTail = operation.catch(() => {});
		return operation;
	}

	flush() {
		return this.writeTail;
	}

	private async appendRecord(line: string): Promise<void> {
		const directory = path.dirname(this.filePath);
		await mkdir(directory, { recursive: true, mode: 0o700 });
		await withHistoryLock(this.filePath, async () => {
			await appendFile(this.filePath, line, { encoding: "utf8", mode: 0o600 });
			const metadata = await stat(this.filePath);
			if (metadata.size > MAX_FILE_BYTES) await compactHistoryFile(this.filePath);
		});
	}
}

export function normalizeHistoryText(text: string): string {
	const trimmed = text.trim();
	return trimmed.startsWith("/") ? "" : trimmed;
}

/** 读取与压缩都从最新记录开始。跨块行按字节拼接，过长的行直接跳到上一个换行符。 */
async function* historyFromEnd(filePath: string) {
	await using file = await open(filePath, "r");
	let position = (await file.stat()).size;
	let fragments: Buffer[] = [];
	let bytes = 0;
	while (position > 0) {
		const length = Math.min(READ_BLOCK_BYTES, position);
		position -= length;
		const block = Buffer.allocUnsafe(length);
		let end = 0;
		while (end < length) {
			const { bytesRead } = await file.read(block, end, length - end, position + end);
			if (!bytesRead) break;
			end += bytesRead;
		}
		while (end > 0) {
			const newline = block.lastIndexOf(0x0a, end - 1);
			const part = block.subarray(newline + 1, end);
			bytes += part.length;
			if (bytes < COMPACT_TARGET_BYTES) fragments.push(part);
			if (newline === -1 && position > 0) break;

			if (bytes > 0 && bytes < COMPACT_TARGET_BYTES) {
				const line = fragments.length === 1 ? part : Buffer.concat(fragments.reverse(), bytes);
				const record = parseHistoryRecord(line.toString("utf8"));
				if (record) yield record;
			}
			fragments = [];
			bytes = 0;
			end = newline;
		}
	}
}

function parseHistoryRecord(line: string): UserHistoryRecord | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!isRecord(value)) return undefined;
	const { timestamp, cwd, session, text } = value;
	if (
		typeof timestamp !== "string"
		|| !Number.isFinite(Date.parse(timestamp))
		|| typeof cwd !== "string"
		|| cwd.length === 0
		|| typeof session !== "string"
		|| session.length === 0
		|| typeof text !== "string"
	) return undefined;
	const normalized = normalizeHistoryText(text);
	return normalized ? { timestamp, cwd, session, text: normalized } : undefined;
}

async function compactHistoryFile(filePath: string): Promise<void> {
	const retainedNewestFirst: string[] = [];
	const pathTexts = new Map<string, Set<string>>();
	let retainedBytes = 0;
	for await (const record of historyFromEnd(filePath)) {
		const cwd = path.resolve(record.cwd);
		const texts = pathTexts.get(cwd) ?? new Set<string>();
		if (texts.size >= USER_HISTORY_LIMIT || texts.has(record.text)) continue;
		const normalizedLine = JSON.stringify({ ...record, cwd });
		const bytes = Buffer.byteLength(normalizedLine) + 1;
		if (retainedBytes + bytes > COMPACT_TARGET_BYTES) continue;
		retainedNewestFirst.push(normalizedLine);
		texts.add(record.text);
		pathTexts.set(cwd, texts);
		retainedBytes += bytes;
	}
	const output = retainedNewestFirst.reverse().join("\n");
	const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	await using cleanup = new AsyncDisposableStack();
	cleanup.defer(() => rm(temporaryPath, { force: true }));
	await writeFile(temporaryPath, output.length === 0 ? "" : `${output}\n`, { encoding: "utf8", mode: 0o600 });
	await rename(temporaryPath, filePath);
	cleanup.move();
}

export async function withHistoryLock(filePath: string, operation: () => Promise<void>) {
	const lockPath = `${filePath}.lock`;
	const deadline = Date.now() + LOCK_TIMEOUT_MS;
	while (true) {
		try {
			await mkdir(lockPath);
			break;
		} catch (error) {
			if (!isNodeError(error, "EEXIST")) throw error;
			if (await removeStaleLock(lockPath)) continue;
			if (Date.now() >= deadline) throw new Error(`Timed out waiting for user history lock: ${lockPath}`);
			await delay(LOCK_RETRY_MS);
		}
	}
	await using _lock = { [Symbol.asyncDispose]: () => rm(lockPath, { recursive: true, force: true }) };
	await operation();
}

async function removeStaleLock(lockPath: string): Promise<boolean> {
	try {
		const metadata = await stat(lockPath);
		if (Date.now() - metadata.mtimeMs < STALE_LOCK_MS) return false;
		await rm(lockPath, { recursive: true, force: true });
		return true;
	} catch (error) {
		if (isNodeError(error, "ENOENT")) return true;
		throw error;
	}
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error && error.code === code;
}
