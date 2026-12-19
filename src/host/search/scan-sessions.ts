import { availableParallelism } from "node:os";
import type { SessionSearchHit, SessionSearchPage } from "../../protocol/session-search.ts";
import { compileSearchTerms } from "../../protocol/match-search-terms.ts";
import { readSessionFile } from "../../harness/session/history/summary-reader.ts";
import { readSessionIndex, sessionSummaries, type SessionSummaryCache } from "../../harness/session/history/catalog.ts";

type SearchBatch = Omit<SessionSearchPage, "done">;
const concurrency = Math.max(4, Math.min(8, Math.floor(availableParallelism() / 2)));
const batchSize = 32;

async function searchFile(file: string, match: ReturnType<typeof compileSearchTerms>, signal: AbortSignal): Promise<SessionSearchHit | undefined> {
	let hit: SessionSearchHit | undefined;
	try {
		await readSessionFile(file, entry => {
			if (entry.type !== "message") return false;
			const excerpt = match(entry.texts);
			if (!excerpt) return false;
			hit = { path: file, source: entry.role, excerpt };
			return true;
		}, signal);
	} catch (error) {
		// 目录快照取得后，会话可能已由另一个窗口删除。
		if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
	}
	return hit;
}

/** 所有客户端共享文件并发预算，查询之间不共享正文或匹配状态。 */
export class SessionSearch {
	constructor(private summaries: SessionSummaryCache) {}

	private active = 0;
	private waiting = new Set<() => void>();
	private async read<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
		signal.throwIfAborted();
		if (this.active >= concurrency) await new Promise<void>((resolve, reject) => {
			const abort = () => { this.waiting.delete(grant); reject(signal.reason); };
			const grant = () => {
				this.waiting.delete(grant); signal.removeEventListener("abort", abort); this.active++; resolve();
			};
			this.waiting.add(grant);
			signal.addEventListener("abort", abort, { once: true });
		});
		else this.active++;
		try { signal.throwIfAborted(); return await operation(); }
		finally { this.active--; this.waiting.values().next().value?.(); }
	}

	async *search(cwd: string, text: string, signal: AbortSignal): AsyncGenerator<SearchBatch, SearchBatch> {
		const match = compileSearchTerms(text);
		const sessions = sessionSummaries(await readSessionIndex([cwd], signal, {
			cache: this.summaries,
			read: (file, reader) => this.read(() => readSessionFile(file, reader, signal), signal),
		}));
		signal.throwIfAborted();
		const remaining: string[] = [];
		let hits: SessionSearchHit[] = [];
		let scanned = 0;
		const total = sessions.length;
		for (const session of sessions) {
			signal.throwIfAborted();
			const excerpt = match([session.title]);
			if (excerpt) {
				hits.push({ path: session.path, source: "title", excerpt }); scanned++;
			} else remaining.push(session.path);
			if (hits.length === batchSize && scanned < total) { yield { hits, scanned, total }; hits = []; }
		}
		if (!remaining.length) return { hits, scanned, total };
		if (hits.length || !scanned) yield { hits, scanned, total };
		hits = [];

		// 至多保留一批结果，在途文件不超过并发预算。暂停拉取时不会继续启动扫描。
		const controller = new AbortController();
		const combined = AbortSignal.any([signal, controller.signal]);
		const pending = new Map<number, Promise<{ index: number; hit: SessionSearchHit | undefined }>>();
		const files = remaining.entries();
		const fill = () => {
			while (pending.size < concurrency) {
				const entry = files.next();
				if (entry.done) break;
				const [index, file] = entry.value;
				pending.set(index, this.read(() => searchFile(file, match, combined), combined).then(hit => ({ index, hit })));
			}
		};
		try {
			fill();
			let published = performance.now();
			while (pending.size) {
				combined.throwIfAborted();
				const result = await Promise.race(pending.values());
				pending.delete(result.index); scanned++;
				if (result.hit) hits.push(result.hit);
				if (scanned < total && (hits.length >= batchSize || performance.now() - published >= 50)) {
					yield { hits, scanned, total };
					hits = []; published = performance.now();
				}
				fill();
			}
			return { hits, scanned, total };
		} finally {
			controller.abort();
			await Promise.allSettled(pending.values());
		}
	}
}
