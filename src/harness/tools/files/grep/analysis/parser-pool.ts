import { availableParallelism } from "node:os";
import { analyzeCodeFile } from "../../../../workspace/code-index/parser.ts";
import type { SyntaxFileIndex } from "../../../../workspace/code-index/types.ts";
import { WorkerTaskPool } from "../../../../platform/workers/worker-task-pool.ts";

// 每个 worker 都持有独立的 Tree-sitter 运行时和语法模块。
const GREP_CONCURRENCY = Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2)));
const GREP_PARSER_BATCH_SIZE = 32;

export interface GrepParseFile {
	readonly path: string;
	readonly text: string;
}
type GrepParserWorkerPool = WorkerTaskPool<GrepParseFile[], SyntaxFileIndex[]>;

const MAIN_THREAD_MAX_PARSE_BYTES = 256 * 1024;
const LOCAL_FILE_COST_MS = 0.4;
const LOCAL_BYTES_PER_MS = 4_000;
const TRANSFER_FILE_COST_MS = 0.1;
const TRANSFER_BYTES_PER_MS = 100_000;
const COLD_WORKER_START_MS = 105;
const WARM_WORKER_START_MS = 3;

function shouldOffloadGrepParsing(files: readonly GrepParseFile[], workerWarm: boolean): boolean {
	let totalBytes = 0;
	for (const file of files) {
		const bytes = Buffer.byteLength(file.text);
		if (bytes >= MAIN_THREAD_MAX_PARSE_BYTES) return true;
		totalBytes += bytes;
	}
	if (totalBytes === 0) return false;
	const workers = Math.min(GREP_CONCURRENCY, Math.ceil(files.length / GREP_PARSER_BATCH_SIZE));
	if (workers <= 1) return false;
	const localMs = files.length * LOCAL_FILE_COST_MS + totalBytes / LOCAL_BYTES_PER_MS;
	const transferMs = files.length * TRANSFER_FILE_COST_MS + totalBytes / TRANSFER_BYTES_PER_MS;
	const startupMs = workerWarm ? WARM_WORKER_START_MS : COLD_WORKER_START_MS;
	return startupMs + localMs / workers + transferMs < localMs;
}

/** 本地和 worker 均按输入顺序返回语法索引。 */
export class GrepParser {
	private pool: GrepParserWorkerPool | undefined;
	private disposed = false;

	async analyzeFiles(files: readonly GrepParseFile[], signal: AbortSignal): Promise<SyntaxFileIndex[]> {
		if (this.disposed || signal.aborted) throw new AbortGrepParse();
		if (!shouldOffloadGrepParsing(files, this.pool !== undefined)) return analyzeLocally(files, signal);
		try {
			const pool = this.pool ??= new WorkerTaskPool(new URL("./parser-worker.ts", import.meta.url), GREP_CONCURRENCY);
			const batches: Promise<SyntaxFileIndex[]>[] = [];
			for (let start = 0; start < files.length; start += GREP_PARSER_BATCH_SIZE) {
				const batch = files.slice(start, start + GREP_PARSER_BATCH_SIZE);
				batches.push(pool.run(batch.map(({ path, text }) => ({ path, text })), signal));
			}
			return (await Promise.all(batches)).flat();
		} catch (error) {
			if (this.disposed || signal.aborted) throw new AbortGrepParse();
			throw error;
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.pool?.dispose();
		this.pool = undefined;
	}
}

export class AbortGrepParse extends Error {}

async function analyzeLocally(files: readonly GrepParseFile[], signal: AbortSignal): Promise<SyntaxFileIndex[]> {
	const result: SyntaxFileIndex[] = [];
	for (const file of files) {
		if (signal.aborted) throw new AbortGrepParse();
		result.push(await analyzeCodeFile(file.path, file.text, signal));
	}
	return result;
}
