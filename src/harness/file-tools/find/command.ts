import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { DirectoryRef } from "../../filesystem/contracts/path.ts";
import type { FsOperationContext } from "../../filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../filesystem/contracts/workspace.ts";
import type { FileToolLimits } from "../../file-tool-limits.ts";
import { fail, isFailed, mapFsError, type FailedResult, type ToolOutcome } from "../shared/result.ts";
import { createFindQueryPlan } from "./query.ts";
import { createLimitedFindRanker } from "./ranker.ts";
import { recordIncomplete, SearchScopeCounts } from "../shared/search-navigation.ts";
import type { FindEntry, FindParams, FindScopeError, FindStats, FindDetails } from "./types.ts";

interface NormalizedFindParams {
	readonly query: string;
	readonly paths: readonly string[];
	readonly glob?: string;
}

interface NormalizedFindScope {
	readonly root: DirectoryRef;
	readonly order: number;
}

interface ScopeDiscovery {
	readonly stats: FindStats;
	readonly consumedEntries: number;
	readonly depthLimited: boolean;
	readonly entryLimited: boolean;
	readonly incomplete: readonly string[];
}

export interface FindCommandContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly limits: Pick<FileToolLimits, "find_result_limit" | "find_max_depth" | "find_max_entries">;
}

/** 路径发现与排名只使用本次调用的状态和取消信号。 */
export async function findFiles(params: FindParams, context: FindCommandContext): Promise<ToolOutcome<FindDetails>> {
	const normalized = validateFindParams(params);
	if (isFailed(normalized)) return normalized;
	const plan = createFindQueryPlan(normalized.query);
	if (isFailed(plan)) return plan;
	if (context.operation.signal.aborted) return aborted();

	const scopeErrors: FindScopeError[] = [];
	const resolved: NormalizedFindScope[] = [];
	for (const [order, inputPath] of normalized.paths.entries()) {
		const root = await resolveSearchRoot(inputPath, context);
		if (isFailed(root)) {
			scopeErrors.push({ path: inputPath, error: root.error });
			continue;
		}
		resolved.push({ root, order });
	}

	const scopes = resolveEffectiveScopes(resolved, context.filesystem);
	const ranker = createLimitedFindRanker(plan, context.limits.find_result_limit);
	const seenPaths = new Set<string>();
	const scopeCounts = new SearchScopeCounts();
	const incomplete: string[] = [];
	let totalCandidates = 0;
	const discoveries: Array<{ scope: NormalizedFindScope; result: ScopeDiscovery }> = [];
	let remainingEntries = context.limits.find_max_entries;
	for (const [scopeIndex, scope] of scopes.entries()) {
		if (context.operation.signal.aborted) return aborted();
		const result = await discoverScope(scope, normalized.glob, remainingEntries, context, (entry) => {
			if (seenPaths.has(entry.path)) return;
			seenPaths.add(entry.path);
			totalCandidates += 1;
			if (ranker.add(entry)) scopeCounts.add(scope.root.displayPath, entry.path);
		});
		if (isFailed(result)) scopeErrors.push({ path: scope.root.displayPath, error: result.error });
		else {
			discoveries.push({ scope, result });
			remainingEntries = Math.max(0, remainingEntries - result.consumedEntries);
			for (const path of result.incomplete) recordIncomplete(incomplete, path);
			if (result.entryLimited) {
				for (const pending of scopes.slice(scopeIndex + 1)) recordIncomplete(incomplete, pending.root.displayPath);
				break;
			}
		}
	}
	if (context.operation.signal.aborted) return aborted();
	const firstDiscovery = discoveries[0];
	if (firstDiscovery === undefined) {
		const first = scopeErrors[0];
		if (first === undefined) return fail("PATH_NOT_FOUND", "No searchable scope was provided.");
		return withScopeErrors({ status: "failed", error: first.error }, normalized.paths, scopeErrors);
	}

	const ranking = ranker.result();
	const selected = ranking.ranked;
	const matches = selected.map(({ entry }) => ({ path: entry.path, kind: entry.kind }));
	const paths = discoveries.map(({ scope }) => scope.root.displayPath);
	const truncatedBy: FindDetails["truncated_by"] = [];
	if (discoveries.some(({ result }) => result.depthLimited)) truncatedBy.push("depth_limit");
	if (discoveries.some(({ result }) => result.entryLimited)) truncatedBy.push("entry_limit");
	if (selected.length < ranking.totalMatches) truncatedBy.push("result_limit");
	return {
		status: "success",
		query: normalized.query,
		path: firstDiscovery.scope.root.displayPath,
		paths,
		...(normalized.glob === undefined ? {} : { glob: normalized.glob }),
		...(scopeErrors.length === 0 ? {} : { scope_errors: scopeErrors }),
		total_candidates: totalCandidates,
		total_matches: ranking.totalMatches,
		returned_matches: matches.length,
		matches,
		stats: sumStats(discoveries),
		truncated_by: truncatedBy,
		...(truncatedBy.length > 0 && { navigation: { narrow: scopeCounts.result(), incomplete } }),
	};
}

function validateFindParams(params: FindParams): ToolOutcome<NormalizedFindParams> {
	const rawPaths = params.path ?? ["."];
	const paths: string[] = [];
	const seen = new Set<string>();
	for (const searchPath of rawPaths) {
		if (searchPath.includes("\0")) return fail("INVALID_PATH", "path must not contain NUL bytes.", { path: searchPath });
		if (!seen.has(searchPath)) {
			seen.add(searchPath);
			paths.push(searchPath);
		}
	}
	if (params.glob !== undefined && (params.glob.includes("\0") || /[\r\n]/u.test(params.glob))) {
		return fail("INVALID_PATH", "glob must be a single-line string without NUL bytes.");
	}
	return {
		query: params.query,
		paths,
		...(params.glob === undefined ? {} : { glob: params.glob }),
	};
}

async function resolveSearchRoot(input: string, context: FindCommandContext): Promise<ToolOutcome<DirectoryRef>> {
	if (input === ".") return context.filesystem.root;
	const resolved = await context.filesystem.paths.resolveExisting(
		input,
		{ expected: "directory", followFinalSymlink: true },
	);
	if (!resolved.ok) {
		const message = resolved.error.code === "not-found" ? "Directory does not exist."
			: resolved.error.code === "not-directory" ? "Path is not a directory."
				: undefined;
		return mapFsError(resolved.error, message === undefined ? {} : { message });
	}
	return resolved.value;
}

function resolveEffectiveScopes(
	scopes: readonly NormalizedFindScope[],
	filesystem: WorkspaceFileSystem,
): NormalizedFindScope[] {
	return scopes.filter((scope, index) => !scopes.some((parent, parentIndex) => {
		if (parentIndex === index || !filesystem.paths.isWithin(parent.root, scope.root)) return false;
		const sameDirectory = filesystem.paths.isWithin(scope.root, parent.root);
		return !sameDirectory || parentIndex < index;
	}));
}

async function discoverScope(
	scope: NormalizedFindScope,
	glob: string | undefined,
	maxEntries: number,
	context: FindCommandContext,
	onEntry: (entry: FindEntry) => void,
): Promise<ToolOutcome<ScopeDiscovery>> {
	const opened = await context.filesystem.discovery.discoverPaths(scope.root, {
		maxDepth: context.limits.find_max_depth,
		maxEntries,
		...(glob === undefined ? {} : { glob }),
	});
	if (!opened.ok) return mapFsError(opened.error, { message: "Directory cannot be searched." });
	let traversedEntries = 0;
	let ignoredEntries = 0;
	let skippedEntries = 0;
	let consumedEntries = 0;
	let depthLimited = false;
	let entryLimited = false;
	const incomplete: string[] = [];
	let processedEvents = 0;
	try {
		for await (const event of opened.value) {
			processedEvents += 1;
			if (processedEvents % 256 === 0) {
				await yieldToEventLoop();
				if (context.operation.signal.aborted) return aborted(scope.root.displayPath);
			}
			if (event.type === "entry") {
				consumedEntries += 1;
				if (event.ref.kind === "file" || event.ref.kind === "directory") {
					traversedEntries += 1;
					onEntry({
						path: normalizeOutputPath(event.ref.displayPath),
						searchPath: event.relativePath,
						kind: event.ref.kind,
						scopeOrder: scope.order,
					});
				}
				continue;
			}
			if (event.type === "skip") {
				if (event.reason === "depth-limit") {
					depthLimited = true;
					recordIncomplete(incomplete, event.path);
				} else if (event.reason === "entry-limit") {
					entryLimited = true;
					recordIncomplete(incomplete, event.path);
				}
				else if (event.reason === "ignored") {
					consumedEntries += 1;
					ignoredEntries += 1;
				} else if (event.reason === "symlink") consumedEntries += 1;
				continue;
			}
			if (event.error.code === "aborted") return aborted(scope.root.displayPath);
			if (event.kind !== undefined) consumedEntries += 1;
			skippedEntries += 1;
		}
	} finally {
		await opened.value.close();
	}
	return {
		stats: {
			traversed_entries: traversedEntries,
			ignored_entries: ignoredEntries,
			skipped_entries: skippedEntries,
		},
		consumedEntries,
		depthLimited,
		entryLimited,
		incomplete,
	};
}

function normalizeOutputPath(value: string): string {
	return value.replaceAll("\\", "/");
}

function sumStats(discoveries: readonly { result: ScopeDiscovery }[]): FindStats {
	return discoveries.reduce<FindStats>((stats, { result }) => ({
		traversed_entries: stats.traversed_entries + result.stats.traversed_entries,
		ignored_entries: stats.ignored_entries + result.stats.ignored_entries,
		skipped_entries: stats.skipped_entries + result.stats.skipped_entries,
	}), { traversed_entries: 0, ignored_entries: 0, skipped_entries: 0 });
}

function withScopeErrors(
	result: FailedResult,
	paths: readonly string[],
	scopeErrors: FindScopeError[],
): FailedResult {
	return {
		...result,
		error: {
			...result.error,
			details: { ...(result.error.details ?? {}), paths: [...paths], scope_errors: scopeErrors },
		},
	};
}

function aborted(path?: string): FailedResult {
	return fail("OPERATION_ABORTED", "find was aborted.", path === undefined ? {} : { path });
}
