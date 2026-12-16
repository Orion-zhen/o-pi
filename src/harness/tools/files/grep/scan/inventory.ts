import type { DiscoveryOptions, DiscoveryRoot } from "../../../../workspace/filesystem/contracts/discovery.ts";
import type { FileSnapshot } from "../../../../workspace/filesystem/contracts/content.ts";
import type { FileRef } from "../../../../workspace/filesystem/contracts/path.ts";
import type { WorkspaceFileSystem } from "../../../../workspace/filesystem/contracts/workspace.ts";
import { fail, isFailed, mapFsError, type ToolOutcome } from "../../shared/result.ts";
import { searchScopeFailure } from "../../shared/search-scopes.ts";
import { recordIncomplete } from "../../shared/search-navigation.ts";
import { createGrepSkippedFiles, type GrepSkipCounts } from "./skipped.ts";
import type { GrepScopeError, TruncationReason } from "../types.ts";
import type { GrepCommandContext } from "../command.ts";
import type { QueryPlan } from "../query-plan.ts";

interface InventoryScope {
	readonly input: string;
	readonly root: DiscoveryRoot;
}

export interface ScopedFile {
	readonly ref: FileRef;
	readonly path: string;
	readonly snapshot: FileSnapshot;
	readonly explicitInputs: string[];
}

export interface ScopeInventory {
	readonly scopes: readonly [InventoryScope, ...InventoryScope[]];
	readonly files: readonly ScopedFile[];
	readonly scopeErrors: readonly GrepScopeError[];
	readonly skipped: GrepSkipCounts;
	readonly traversedEntries: number;
	readonly truncationReasons: readonly TruncationReason[];
	readonly incomplete: readonly string[];
}

/** 遍历期间按文件身份去重，只为首次出现的文件预留搜索字节。 */
export async function buildScopeInventory(
	{ paths, glob }: QueryPlan,
	{ filesystem, operation, limits }: GrepCommandContext,
): Promise<ToolOutcome<ScopeInventory>> {
	const options: DiscoveryOptions = {
		entryBudget: { remaining: limits.grep_max_entries },
		maxDepth: limits.grep_max_depth,
		...(glob === undefined ? {} : { glob }),
	};
	const scopes: InventoryScope[] = [];
	const files = new Map<string, ScopedFile>();
	const scopeErrors: GrepScopeError[] = [];
	const skipped = createGrepSkippedFiles();
	const incomplete: string[] = [];
	const reasons = new Set<TruncationReason>();
	let remainingBytes = limits.grep_max_search_bytes;

	for (const [index, input] of paths.entries()) {
		if (operation.signal.aborted) return aborted(input);
		const opened = await openScope(input, filesystem, options);
		if (isFailed(opened)) {
			if (opened.error.code === "OPERATION_ABORTED") return opened;
			scopeErrors.push({ path: input, error: opened.error });
			continue;
		}
		const { root, events } = opened;
		scopes.push({ input, root });
		const explicit = root.kind === "file";
		for await (const event of events) {
			if (operation.signal.aborted) return aborted(root.displayPath);
			if (event.type === "skip") {
				if (event.reason === "depth-limit" || event.reason === "entry-limit") {
					reasons.add(event.reason === "depth-limit" ? "depth_limit" : "entry_limit");
					recordIncomplete(incomplete, event.path);
				}
				continue;
			}
			if (event.type === "error") {
				const { code } = event.error;
				if (code === "aborted") return aborted(root.displayPath);
				if (code === "access-denied") skipped.access_denied++;
				if (code === "not-found" || code === "not-file") skipped.changed++;
				continue;
			}
			const { ref, snapshot } = event;
			if (ref.kind !== "file") continue;
			const existing = files.get(snapshot.identity);
			if (existing) {
				if (explicit && !existing.explicitInputs.includes(input)) existing.explicitInputs.push(input);
				continue;
			}
			if (snapshot.sizeBytes > remainingBytes) {
				reasons.add("byte_limit");
				recordIncomplete(incomplete, ref.displayPath);
				break;
			}
			remainingBytes -= snapshot.sizeBytes;
			files.set(snapshot.identity, {
				ref, snapshot, path: ref.displayPath.replaceAll("\\", "/"),
				explicitInputs: explicit ? [input] : [],
			});
		}
		if (reasons.has("entry_limit") || reasons.has("byte_limit")) {
			for (const pending of paths.slice(index + 1)) recordIncomplete(incomplete, pending);
			break;
		}
	}

	const [first, ...rest] = scopes;
	if (!first) return searchScopeFailure(paths, scopeErrors);
	return {
		scopes: [first, ...rest],
		files: [...files.values()],
		scopeErrors,
		skipped,
		incomplete,
		traversedEntries: limits.grep_max_entries - options.entryBudget.remaining,
		truncationReasons: (["depth_limit", "entry_limit", "byte_limit"] as const).filter(reason => reasons.has(reason)),
	};
}

async function openScope(input: string, filesystem: WorkspaceFileSystem, options: DiscoveryOptions) {
	const resolved = await filesystem.paths.resolveExisting(input, { expected: "any", followFinalSymlink: true });
	if (!resolved.ok) return mapFsError(resolved.error, resolved.error.code === "not-found" ? { message: "Path does not exist." } : {});
	const root = resolved.value;
	if (root.kind !== "file" && root.kind !== "directory") {
		return fail("INVALID_PATH", "Path must be a regular file or directory.", { path: root.displayPath });
	}
	const opened = await filesystem.discovery.discover(root, options);
	if (!opened.ok) {
		const path = root.displayPath;
		return mapFsError(opened.error, root.kind === "file" ? { path, notFound: "file" } : { path, message: "Path cannot be searched." });
	}
	return { root, events: opened.value };
}

function aborted(path: string) {
	return fail("OPERATION_ABORTED", "Operation aborted.", { path });
}
