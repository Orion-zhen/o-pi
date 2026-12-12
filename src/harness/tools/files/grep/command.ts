import { structureIssues } from "../../../workspace/code-index/units/structure.ts";
import type { AnalyzeCode, PrepareCodeAnalysis } from "../../../workspace/code-index/types.ts";
import type { FsOperationContext } from "../../../workspace/filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../../workspace/filesystem/contracts/workspace.ts";
import type { FileToolLimits } from "../limits.ts";
import { searchScopeFailure } from "../shared/search-scopes.ts";
import { fail, isFailed, type ToolOutcome } from "../shared/result.ts";
import { GrepContentCache, type GrepContentCacheLease } from "./scan/content-cache.ts";
import { buildScopeInventory, type ScopeInventory } from "./scan/inventory.ts";
import { buildRankedRegions } from "./ranking/regions.ts";
import { packGrepResults } from "./output/packer.ts";
import { createQueryPlan, type QueryPlan } from "./query-plan.ts";
import { compactGrepSkippedFiles } from "./scan/skipped.ts";
import { completeAnalysis } from "./analysis/regionizer.ts";
import { GrepDocuments } from "./analysis/documents.ts";
import { GrepSyntax } from "./analysis/syntax.ts";
import { analyzeSymbols } from "./analysis/symbol-analysis.ts";
import { scanInventoryText, type TextScanStats } from "./scan/text-scanner.ts";
import type { GrepParams, GrepScopeError, GrepStats, GrepSuccess } from "./types.ts";

export interface GrepCommandContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly limits: Pick<FileToolLimits,
		"grep_max_depth" | "grep_max_entries" | "grep_max_search_bytes" | "grep_ast_max_file_bytes" | "grep_content_cache_bytes" | "grep_content_cache_entries" | "grep_result_limit" | "grep_related_result_limit" | "grep_regional_display_limit">;
	readonly analysis?: { prepareCodeAnalysis: PrepareCodeAnalysis; analyzeCode: AnalyzeCode };
}

/** 跨调用共享正文、语法缓存和解析器。调用的取消信号由文件系统租约管理。 */
export class GrepTool {
	private readonly contentCache = new GrepContentCache();
	private readonly syntax = new GrepSyntax();

	async execute(params: GrepParams, context: GrepCommandContext): Promise<ToolOutcome<GrepSuccess>> {
		if (context.operation.signal.aborted) return aborted();
		const plan = createQueryPlan(params);
		if (isFailed(plan)) return plan;
		const contentCache = this.contentCache.acquire(
			context.limits.grep_content_cache_bytes,
			context.limits.grep_content_cache_entries,
		);
		try {
			return await this.grep(plan, context, contentCache);
		} finally {
			contentCache.dispose();
		}
	}

	dispose(): void {
		this.contentCache.dispose();
		this.syntax.dispose();
	}

	private async grep(
		plan: QueryPlan,
		context: GrepCommandContext,
		contentCache: GrepContentCacheLease,
	): Promise<ToolOutcome<GrepSuccess>> {
		const inventory = await buildScopeInventory({
			paths: plan.paths,
			...(plan.glob === undefined ? {} : { glob: plan.glob }),
		}, {
			filesystem: context.filesystem,
			operation: context.operation,
			maxDepth: context.limits.grep_max_depth,
			maxEntries: context.limits.grep_max_entries,
			maxSearchBytes: context.limits.grep_max_search_bytes,
		});
		if (isFailed(inventory)) return inventory;
		const documents = new GrepDocuments(inventory, context.filesystem, contentCache,
			context.limits.grep_ast_max_file_bytes, this.syntax, context.operation.signal);
		if (context.analysis) {
			const paths = inventory.files.filter(file => documents.eligible(file.path)).map(file => file.path);
			if (paths.length > 0) void context.analysis.prepareCodeAnalysis({ paths, signal: context.operation.signal }).catch(() => undefined);
		}
		const scanned = await scanInventoryText(inventory, plan, {
			filesystem: context.filesystem,
			operation: context.operation,
			documents,
		});
		if (isFailed(scanned)) return scanned;
		if (context.operation.signal.aborted) return aborted();
		const scope = successfulScopeState(plan, inventory, scanned.scopeErrors);
		if (isFailed(scope)) return scope;
		const symbols = await analyzeSymbols(plan, documents, scanned, context);
		if (isFailed(symbols)) return symbols;
		const analysis = await completeAnalysis(documents, symbols.syntaxFiles, symbols.files, context.operation.signal);
		if (isFailed(analysis)) return analysis;
		const candidates = buildRankedRegions(plan, scanned, analysis.files, symbols.files, context.limits);
		return packGrepResults({
			query: plan.query,
			queryMode: plan.queryMode,
			paths: scope.paths,
			scopeErrors: scope.errors,
			...candidates,
			analysis: symbols.coverage,
			structureIssues: analysis.files.flatMap((file) => structureIssues(file.analysis)),
			stats: grepStats(inventory, scanned.stats, scanned.totalHits, analysis.files.length, analysis.astSkippedOversizedFiles),
			truncationReasons: inventory.truncationReasons,
			incomplete: inventory.incomplete,
			resultLimit: context.limits.grep_result_limit,
			regionalDisplayLimit: context.limits.grep_regional_display_limit,
		});
	}
}

function successfulScopeState(
	plan: QueryPlan,
	inventory: ScopeInventory,
	scanErrors: readonly GrepScopeError[],
): ToolOutcome<{ readonly paths: [string, ...string[]]; readonly errors: GrepScopeError[] }> {
	const errors = [...inventory.scopeErrors, ...scanErrors];
	const failed = new Set(scanErrors.map(item => item.path));
	const paths = new Set(inventory.scopes.filter(scope => !failed.has(scope.input)).map(scope => scope.root.displayPath));
	const [first, ...rest] = paths;
	return first === undefined ? searchScopeFailure(plan.paths, errors) : { paths: [first, ...rest], errors };
}

function grepStats(
	inventory: ScopeInventory,
	scan: TextScanStats,
	textHits: number,
	parsedFiles: number,
	astSkippedOversizedFiles: number,
): Omit<GrepStats, "dropped_related_results"> {
	const skipped = compactGrepSkippedFiles(scan.skipped);
	return {
		traversed_entries: inventory.traversedEntries,
		searched_files: scan.searchedFiles,
		searched_bytes: scan.searchedBytes,
		text_hits: textHits,
		parsed_files: parsedFiles,
		dropped_text_hits: scan.droppedTextHits,
		dropped_related_anchors: scan.droppedRelatedAnchors,
		ast_skipped_oversized_files: astSkippedOversizedFiles,
		...(Object.keys(skipped).length === 0 ? {} : { skipped_files: skipped }),
	};
}

function aborted(): ReturnType<typeof fail> {
	return fail("OPERATION_ABORTED", "grep was aborted.");
}
