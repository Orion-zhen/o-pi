import type { CodeDocument, QueryCodeUnit, SyntaxFileIndex } from "../../../../workspace/code-index/types.ts";
import { WorkerTaskAbortedError } from "../../../../platform/workers/worker-task-pool.ts";
import { GrepParser } from "./parser-pool.ts";

const AST_CACHE_MAX_ENTRIES = 2_048;

export type GrepCodeUnit = SyntaxFileIndex["units"][number] | QueryCodeUnit;

/** 跨调用只缓存正文派生的语法，不保存查询关系。 */
export class GrepSyntax {
	private readonly parser = new GrepParser();
	private readonly cache = new Map<string, SyntaxFileIndex>();

	async analyze(documents: readonly CodeDocument[], filesystemId: string, signal: AbortSignal): Promise<SyntaxFileIndex[]> {
		const results: SyntaxFileIndex[] = [];
		const pending: Array<CodeDocument & { readonly cacheKey: string }> = [];
		for (const document of documents) {
			const cacheKey = [filesystemId, document.path, document.hash].join("\0");
			const cached = this.cache.get(cacheKey);
			if (cached === undefined) pending.push({ ...document, cacheKey });
			else {
				this.cache.delete(cacheKey);
				this.cache.set(cacheKey, cached);
				results.push(cached);
			}
		}
		if (!pending.length) return results;
		try {
			const parsed = await this.parser.analyzeFiles(pending, signal);
			for (const [index, file] of pending.entries()) {
				const analysis = parsed[index];
				if (!analysis) throw new Error(`grep parser omitted ${file.path}`);
				this.cache.set(file.cacheKey, analysis);
			}
			for (const analysis of parsed) results.push(analysis);
		} catch (error) {
			if (signal.aborted || error instanceof WorkerTaskAbortedError) throw error;
			// worker 失败只取消结构增强，不在主线程重试。
			for (const { path } of pending) results.push({ path, status: "error", units: [] });
		}
		while (this.cache.size > AST_CACHE_MAX_ENTRIES) {
			const oldest = this.cache.keys().next();
			if (oldest.done) break;
			this.cache.delete(oldest.value);
		}
		return results;
	}

	dispose(): void {
		this.cache.clear();
		this.parser.dispose();
	}
}
