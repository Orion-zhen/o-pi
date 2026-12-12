import type { DiscoveryEvent, DiscoveryOptions } from "../../../../workspace/filesystem/contracts/discovery.ts";
import type { FileSnapshot } from "../../../../workspace/filesystem/contracts/metadata.ts";
import type { DirectoryRef, FileRef } from "../../../../workspace/filesystem/contracts/path.ts";
import type { FsOperationContext } from "../../../../workspace/filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../../../workspace/filesystem/contracts/workspace.ts";
import { fail, isFailed, mapFsError, type BasicFailure, type ToolOutcome } from "../../shared/result.ts";
import { searchScopeFailure, type SearchPaths } from "../../shared/search-scopes.ts";
import { recordIncomplete } from "../../shared/search-navigation.ts";
import { createGrepSkippedFiles, type GrepSkipCounts } from "./skipped.ts";
import type { GrepScopeError, TruncationReason } from "../types.ts";

export interface InventoryScope {
	readonly input: string;
	readonly root: FileRef | DirectoryRef;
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

export interface ScopeInventoryContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly maxDepth: number;
	readonly maxEntries: number;
	readonly maxSearchBytes: number;
}

interface MutableInventoryState {
	readonly context: ScopeInventoryContext;
	readonly discoveryOptions: DiscoveryOptions;
	readonly scopes: InventoryScope[];
	readonly files: Map<string, ScopedFile>;
	readonly scopeErrors: GrepScopeError[];
	readonly skipped: GrepSkipCounts;
	readonly truncationReasons: Set<TruncationReason>;
	readonly incomplete: string[];
	reservedSearchBytes: number;
}

/** 只聚合每个 scope 的 discovery 事实，不读取正文或实现文件发现策略。 */
export async function buildScopeInventory(
	input: { readonly paths: SearchPaths; readonly glob?: string },
	context: ScopeInventoryContext,
): Promise<ToolOutcome<ScopeInventory>> {
	const entryBudget = { remaining: context.maxEntries };
	const state: MutableInventoryState = {
		context,
		discoveryOptions: {
			entryBudget,
			maxDepth: context.maxDepth,
			...(input.glob === undefined ? {} : { glob: input.glob }),
		},
		scopes: [],
		files: new Map(),
		scopeErrors: [],
		skipped: createGrepSkippedFiles(),
		truncationReasons: new Set(),
		incomplete: [],
		reservedSearchBytes: 0,
	};

	for (const [scopeIndex, scopeInput] of input.paths.entries()) {
		if (context.operation.signal.aborted) return aborted(scopeInput);
		const resolved = await resolveScope(scopeInput, context);
		if (isFailed(resolved)) {
			if (resolved.error.code === "OPERATION_ABORTED") return resolved;
			state.scopeErrors.push({ path: scopeInput, error: resolved.error });
			continue;
		}
		const visibility = await context.filesystem.visibility.evaluate(resolved, "search");
		if (!visibility.ok) {
			const failure = mapFsError(visibility.error, { path: resolved.displayPath });
			if (failure.error.code === "OPERATION_ABORTED") return failure;
			state.scopeErrors.push({ path: scopeInput, error: failure.error });
			continue;
		}
		const scope: InventoryScope = {
			input: scopeInput,
			root: resolved,
		};
		const discovered = await discoverScope(scope, state);
		if (isFailed(discovered)) {
			if (discovered.error.code === "OPERATION_ABORTED") return discovered;
			state.scopeErrors.push({ path: scopeInput, error: discovered.error });
		} else {
			state.scopes.push(scope);
			if (state.truncationReasons.has("entry_limit") || state.truncationReasons.has("byte_limit")) {
				for (const pending of input.paths.slice(scopeIndex + 1)) recordIncomplete(state.incomplete, pending);
				break;
			}
		}
	}

	const [firstScope, ...otherScopes] = state.scopes;
	if (firstScope === undefined) return searchScopeFailure(input.paths, state.scopeErrors);
	return {
		scopes: [firstScope, ...otherScopes],
		incomplete: state.incomplete,
		files: [...state.files.values()],
		scopeErrors: state.scopeErrors,
		skipped: state.skipped,
		traversedEntries: context.maxEntries - entryBudget.remaining,
		truncationReasons: (["depth_limit", "entry_limit", "byte_limit"] as const)
			.filter((reason) => state.truncationReasons.has(reason)),
	};
}

async function resolveScope(input: string, context: ScopeInventoryContext): Promise<FileRef | DirectoryRef | BasicFailure> {
	const resolved = await context.filesystem.paths.resolveExisting(
		input,
		{ expected: "any", followFinalSymlink: true },
	);
	if (!resolved.ok) return mapFsError(resolved.error, resolved.error.code === "not-found" ? { message: "Path does not exist." } : {});
	if (resolved.value.kind !== "file" && resolved.value.kind !== "directory") {
		return fail("INVALID_PATH", "Path must be a regular file or directory.", { path: resolved.value.displayPath });
	}
	return resolved.value;
}

async function discoverScope(scope: InventoryScope, state: MutableInventoryState): Promise<void | BasicFailure> {
	const opened = await state.context.filesystem.discovery.discover(scope.root, state.discoveryOptions);
	if (!opened.ok) {
		return mapFsError(opened.error, {
			...(scope.root.kind === "file" ? { notFound: "file" as const } : { message: "Path cannot be searched." }),
			path: scope.root.displayPath,
		});
	}
	for await (const event of opened.value) {
		if (state.context.operation.signal.aborted) return aborted(scope.root.displayPath);
		const consumed = consumeDiscoveryEvent(event, scope, state);
		if (consumed === "byte-limit") break;
		if (consumed !== undefined) return consumed;
	}
}

function consumeDiscoveryEvent(
	event: DiscoveryEvent,
	scope: InventoryScope,
	state: MutableInventoryState,
): BasicFailure | "byte-limit" | undefined {
	if (event.type === "skip") {
		if (event.reason === "depth-limit" || event.reason === "entry-limit") {
			state.truncationReasons.add(event.reason === "depth-limit" ? "depth_limit" : "entry_limit");
			recordIncomplete(state.incomplete, event.path);
		}
		return;
	}
	if (event.type === "error") {
		if (event.error.code === "aborted") return aborted(scope.root.displayPath);
		if (event.error.code === "access-denied") state.skipped.access_denied += 1;
		else if (event.error.code === "not-found" || event.error.code === "not-file") state.skipped.changed += 1;
		return;
	}
	if (event.ref.kind !== "file") return;
	return addFile(event.ref, event.snapshot, scope, state)
		? undefined
		: "byte-limit";
}

function normalizeOutputPath(value: string): string {
	return value.replaceAll("\\", "/");
}

function addFile(
	ref: FileRef,
	snapshot: FileSnapshot,
	scope: InventoryScope,
	state: MutableInventoryState,
): boolean {
	const existing = state.files.get(snapshot.identity);
	const explicitFile = scope.root.kind === "file";
	if (existing !== undefined) {
		if (explicitFile && !existing.explicitInputs.includes(scope.input)) existing.explicitInputs.push(scope.input);
		return true;
	}
	if (snapshot.sizeBytes > state.context.maxSearchBytes - state.reservedSearchBytes) {
		state.truncationReasons.add("byte_limit");
		recordIncomplete(state.incomplete, ref.displayPath);
		return false;
	}
	state.reservedSearchBytes += snapshot.sizeBytes;
	state.files.set(snapshot.identity, {
		ref,
		path: normalizeOutputPath(ref.displayPath),
		snapshot,
		explicitInputs: explicitFile ? [scope.input] : [],
	});
	return true;
}

function aborted(path?: string): BasicFailure {
	return fail("OPERATION_ABORTED", "Operation aborted.", path === undefined ? {} : { path });
}
