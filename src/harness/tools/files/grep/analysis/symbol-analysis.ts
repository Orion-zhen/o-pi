import type { AnalyzedFileIndex, CodeDocument, CodeFileAnalysis, CodeAnalysisTarget } from "../../../../workspace/code-index/types.ts";
import { WorkerTaskAbortedError } from "../../../../platform/workers/worker-task-pool.ts";
import { fail } from "../../shared/result.ts";
import type { GrepCommandContext } from "../command.ts";
import type { QueryPlan } from "../query-plan.ts";
import type { TextScanResult } from "../scan/text-scanner.ts";
import type { GrepDocuments } from "./documents.ts";
import type { GrepCodeUnit } from "./syntax.ts";

export interface GrepFileAnalysis {
	readonly analysis: AnalyzedFileIndex<GrepCodeUnit>;
	readonly selectedIds: readonly string[];
}

/** 先接纳 LSP 的逐文件结果，再用语法索引补全其余文件。 */
export async function analyzeFiles(plan: QueryPlan, documents: GrepDocuments, scan: TextScanResult, context: GrepCommandContext) {
	const { signal } = context.operation;
	const results = await analyzeSymbols(plan, documents, scan, context);
	if (signal.aborted) return aborted();

	const files: GrepFileAnalysis[] = [];
	const handled = new Set<string>();
	for (const { coverage, file } of results) {
		if (file) {
			files.push(file);
			handled.add(coverage.path);
		} else if (scan.totalHits === 0 && (coverage.symbols === "ok" || coverage.symbols === "skipped")) {
			// 零命中时，成功空结果和预算外候选不再触发语法搜索。
			handled.add(coverage.path);
		}
	}
	const pending: CodeDocument[] = [];
	let astSkippedOversizedFiles = 0;
	for (const file of scan.analysisFiles) {
		if (handled.has(file.path)) continue;
		if (file.size > documents.maxFileBytes) astSkippedOversizedFiles++;
		else if (file.document) pending.push(file.document);
	}
	try {
		for (const analysis of await documents.analyze(pending)) {
			if (analysis.status === "parsed") files.push({ analysis, selectedIds: [] });
		}
	} catch (error) {
		if (signal.aborted || error instanceof WorkerTaskAbortedError) return aborted();
		throw error;
	}
	if (signal.aborted) return aborted();
	files.sort(({ analysis: a }, { analysis: b }) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
	return { files, astSkippedOversizedFiles, coverage: results.map(result => result.coverage) };
}

async function analyzeSymbols(
	plan: QueryPlan, documents: GrepDocuments, scan: TextScanResult, context: GrepCommandContext,
): Promise<readonly CodeFileAnalysis[]> {
	if (!context.analysis) return [];
	const targets = codeAnalysisTargets(scan).filter(target => documents.eligible(target.path));
	if (!targets.length) return [];
	const analysis = await context.analysis.analyzeCode({
		query: plan.targetQuery || plan.query,
		targets,
		allowRelated: scan.totalHits === 0,
		limit: context.limits.grep_result_limit,
		load: path => documents.load(path),
		syntax: (document, signal) => documents.syntax(document, signal),
		signal: context.operation.signal,
	}).catch(() => undefined);
	return analysis?.results ?? targets.map(({ path }) => ({ coverage: { path, symbols: "unavailable" } }));
}

function codeAnalysisTargets(scan: TextScanResult): CodeAnalysisTarget[] {
	if (scan.totalHits === 0) return scan.analysisFiles.map(({ path }) => ({ path, ranges: [] }));
	return Array.from(Map.groupBy(scan.hits, hit => hit.path), ([path, hits]) => ({
		path, ranges: hits.map(({ byteStart, byteEnd }) => ({ startByte: byteStart, endByte: byteEnd })),
	}));
}

function aborted() {
	return fail("OPERATION_ABORTED", "grep was aborted.");
}
