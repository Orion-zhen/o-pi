import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import type { DirectoryRef } from "../../../workspace/filesystem/contracts/path.ts";
import type { FsOperationContext } from "../../../workspace/filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../../workspace/filesystem/contracts/workspace.ts";
import type { FileToolLimits } from "../limits.ts";
import { fail, isFailed, mapFsError, type ToolOutcome } from "../shared/result.ts";
import { createFindQueryPlan } from "./query.ts";
import { createLimitedFindRanker } from "./ranker.ts";
import { normalizeSearchPaths, searchScopeFailure, type SearchPaths } from "../shared/search-scopes.ts";
import { recordIncomplete, SearchScopeCounts } from "../shared/search-navigation.ts";
import type { FindParams, FindScopeError, FindDetails } from "./types.ts";

export interface FindCommandContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly limits: Pick<FileToolLimits, "find_result_limit" | "find_max_depth" | "find_max_entries">;
}

/** 路径发现与排名只使用本次调用的状态和取消信号。 */
export async function findFiles(params: FindParams, { filesystem, operation, limits }: FindCommandContext): Promise<ToolOutcome<FindDetails>> {
	const inputs = normalizeSearchPaths(params.path && new Set(params.path));
	if (isFailed(inputs)) return inputs;
	if (params.glob !== undefined && /[\0\r\n]/u.test(params.glob)) {
		return fail("INVALID_PATH", "glob must be a single-line string without NUL bytes.");
	}
	const plan = createFindQueryPlan(params.query);
	if (isFailed(plan)) return plan;
	if (operation.signal.aborted) return aborted();

	const { scopes, scopeErrors } = await resolveScopes(inputs, filesystem);
	const ranker = createLimitedFindRanker(plan, limits.find_result_limit);
	const seenPaths = new Set<string>();
	const scopeCounts = new SearchScopeCounts();
	const paths: string[] = [];
	const incomplete: string[] = [];
	const stats = { traversed_entries: 0, ignored_entries: 0, skipped_entries: 0 };
	let depthLimited = false;
	let entryLimited = false;
	const glob = params.glob === undefined ? {} : { glob: params.glob };
	const entryBudget = { remaining: limits.find_max_entries };
	for (const [index, { root, order }] of scopes.entries()) {
		if (operation.signal.aborted) return aborted();
		const opened = await filesystem.discovery.discoverPaths(root, { entryBudget, maxDepth: limits.find_max_depth, ...glob });
		if (!opened.ok) {
			const { error } = mapFsError(opened.error, { message: "Directory cannot be searched." });
			scopeErrors.push({ path: root.displayPath, error });
			continue;
		}
		paths.push(root.displayPath);
		let processed = 0;
		for await (const event of opened.value) {
			if (++processed % 256 === 0) {
				await yieldToEventLoop();
				if (operation.signal.aborted) return aborted();
			}
			if (event.type === "error") {
				if (event.error.code === "aborted") return aborted();
				stats.skipped_entries++;
				continue;
			}
			if (event.type === "skip") {
				if (event.reason === "ignored") stats.ignored_entries++;
				if (event.reason === "depth-limit" || event.reason === "entry-limit") {
					recordIncomplete(incomplete, event.path);
					if (event.reason === "depth-limit") depthLimited = true;
					else entryLimited = true;
				}
				continue;
			}
			const path = event.ref.displayPath.replaceAll("\\", "/");
			if (seenPaths.has(path)) continue;
			seenPaths.add(path);
			if (ranker.add({ path, searchPath: event.relativePath, kind: event.ref.kind, scopeOrder: order })) {
				scopeCounts.add(root.displayPath, path);
			}
		}
		if (entryLimited) {
			for (const pending of scopes.slice(index + 1)) recordIncomplete(incomplete, pending.root.displayPath);
			break;
		}
	}
	if (operation.signal.aborted) return aborted();
	const first = paths[0];
	if (first === undefined) return searchScopeFailure(inputs, scopeErrors);

	const { ranked, totalMatches } = ranker.result();
	const matches = ranked.map(({ entry }) => ({ path: entry.path, kind: entry.kind }));
	const truncatedBy: FindDetails["truncated_by"] = [];
	if (depthLimited) truncatedBy.push("depth_limit");
	if (entryLimited) truncatedBy.push("entry_limit");
	if (matches.length < totalMatches) truncatedBy.push("result_limit");
	stats.traversed_entries = limits.find_max_entries - entryBudget.remaining;
	return {
		status: "success",
		query: params.query,
		path: first,
		paths,
		...glob,
		...(scopeErrors.length > 0 && { scope_errors: scopeErrors }),
		total_candidates: seenPaths.size,
		total_matches: totalMatches,
		returned_matches: matches.length,
		matches,
		stats,
		truncated_by: truncatedBy,
		...(truncatedBy.length > 0 && { navigation: { narrow: scopeCounts.result(), incomplete } }),
	};
}

async function resolveScopes(inputs: SearchPaths, filesystem: WorkspaceFileSystem) {
	const resolved: { root: DirectoryRef; order: number }[] = [];
	const scopeErrors: FindScopeError[] = [];
	for (const [order, path] of inputs.entries()) {
		if (path === ".") {
			resolved.push({ root: filesystem.root, order });
			continue;
		}
		const result = await filesystem.paths.resolveExisting(path, { expected: "directory", followFinalSymlink: true });
		if (result.ok) {
			resolved.push({ root: result.value, order });
			continue;
		}
		const message = result.error.code === "not-found" ? "Directory does not exist."
			: result.error.code === "not-directory" ? "Path is not a directory."
				: result.error.message;
		scopeErrors.push({ path, error: mapFsError(result.error, { message }).error });
	}
	// 父目录覆盖子目录，相同目录只保留输入顺序最早的一个。
	const scopes = resolved.filter(({ root, order }) => !resolved.some(parent =>
		parent.order !== order && filesystem.paths.isWithin(parent.root, root)
		&& (parent.order < order || !filesystem.paths.isWithin(root, parent.root))));
	return { scopes, scopeErrors };
}

function aborted() {
	return fail("OPERATION_ABORTED", "find was aborted.");
}
