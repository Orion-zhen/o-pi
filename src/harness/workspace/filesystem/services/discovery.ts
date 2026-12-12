import path from "node:path";
import picomatch from "picomatch";

import type {
	Discovery,
	DiscoveryEntryEvent,
	DiscoveryErrorEvent,
	DiscoveryOperations,
	DiscoveryOptions,
	DiscoveryRoot,
	DiscoverySkipEvent,
	PathDiscovery,
	PathDiscoveryEntryEvent,
} from "../contracts/discovery.ts";
import { toFileSnapshot, type MetadataOperations } from "../contracts/metadata.ts";
import type { DirectoryRef, ExistingRef, FileRef, SymlinkRef } from "../contracts/path.ts";
import { fsFailure, fsSuccess, type FsError, type FsOperationContext, type FsResult } from "../contracts/result.ts";
import type { VisibilityAnnotation, VisibilityOperations } from "../contracts/visibility.ts";
import { mapNativeError } from "../kernel/native-error.ts";
import type { WorkspaceNamespace } from "../kernel/namespace.ts";
import type { NativeDirectoryEntry, NativeFileSystem } from "../contracts/native.ts";
import { DIRECTORY_ENTRY_CONCURRENCY } from "./concurrency.ts";
import { compareLogicalPath } from "./path-order.ts";
import { nativeIdentity } from "./ref.ts";

interface GlobSelector {
	readonly staticDirectoryPrefix?: string;
	matches(relativePath: string, kind: "file" | "directory"): boolean;
}

interface DirectoryStart {
	readonly root: DirectoryRef;
	readonly depthOffset: number;
	readonly relativePrefix: string;
}

type WalkEvent<T extends object> = (PathDiscoveryEntryEvent & T) | DiscoverySkipEvent | DiscoveryErrorEvent;

type ResolveEntry<T extends object> = (directory: DirectoryRef, entry: NativeDirectoryEntry, relativePath: string) =>
	Promise<FsResult<{ ref: ExistingRef; relativePath: string | undefined; fields: T }>>;

type PreparedChild<T extends object> =
	| { type: "blocked"; path: string }
	| { type: "error"; error: FsError }
	| { type: "symlink"; ref: SymlinkRef }
	| { type: "entry"; ref: ExistingRef; relativePath: string | undefined; fields: T; visibility: VisibilityAnnotation };

interface DiscoveryDependencies {
	readonly native: NativeFileSystem;
	readonly namespace: WorkspaceNamespace;
	readonly visibility: VisibilityOperations;
	readonly context: FsOperationContext;
}

/** 范围准备与两种发现模式共用同一条遍历链，不再转换中间遍历事件。 */
export class WorkspaceDiscoveryService implements DiscoveryOperations {
	private cachedGlob?: { readonly input: string; readonly selector: GlobSelector };

	constructor(private readonly dependencies: DiscoveryDependencies, private readonly metadata: MetadataOperations) {}

	async discover(root: DiscoveryRoot, options: DiscoveryOptions): Promise<FsResult<Discovery>> {
		const selector = this.selector(root, options.glob);
		if (!selector.ok) return selector;
		if (root.kind === "file") return this.prepareFile(root, options, selector.value);
		const { namespace } = this.dependencies;
		return this.openDirectory(root, options, selector.value, async (directory, entry) => {
			const child = await namespace.resolveChild(directory, entry.name);
			if (!child.ok) return child;
			const { ref, metadata } = child.value;
			return fsSuccess({ ref, relativePath: namespace.relative(root, ref), fields: { snapshot: toFileSnapshot(metadata) } });
		});
	}

	async discoverPaths(root: DirectoryRef, options: DiscoveryOptions): Promise<FsResult<PathDiscovery>> {
		const selector = this.selector(root, options.glob);
		if (!selector.ok) return selector;
		const { namespace } = this.dependencies;
		return this.openDirectory(root, options, selector.value, async (directory, entry, relativePath) => {
			if (entry.kind === "file" || entry.kind === "directory") {
				const ref = namespace.projectListedChild(directory, entry.name, entry.kind);
				return ref.ok ? fsSuccess({ ref: ref.value, relativePath, fields: {} }) : ref;
			}
			const child = await namespace.resolveChild(directory, entry.name);
			return child.ok ? fsSuccess({ ref: child.value.ref, relativePath, fields: {} }) : child;
		});
	}

	private selector(root: DiscoveryRoot, glob?: string): FsResult<GlobSelector | undefined> {
		if (this.dependencies.context.signal.aborted) return aborted(root.displayPath);
		if (glob === undefined) return fsSuccess(undefined);
		if (this.cachedGlob?.input === glob) return fsSuccess(this.cachedGlob.selector);
		const compiled = compileGlob(glob, root.displayPath);
		if (compiled.ok) this.cachedGlob = { input: glob, selector: compiled.value };
		return compiled;
	}

	private async *singleEvent<E extends DiscoveryEntryEvent | DiscoverySkipEvent = never>(root: DiscoveryRoot, event?: E): AsyncGenerator<E | DiscoveryErrorEvent> {
		if (this.dependencies.context.signal.aborted) yield abortedEvent(root.displayPath);
		else if (event !== undefined) yield event;
	}

	private async prepareFile(
		root: FileRef,
		options: DiscoveryOptions,
		selector: GlobSelector | undefined,
	): Promise<FsResult<Discovery>> {
		const identity = nativeIdentity(this.dependencies.namespace, root);
		if (!identity.ok) return identity;
		const relativePath = this.dependencies.namespace.pathApi.basename(identity.value.lexicalPath);
		if (selector !== undefined && !selector.matches(relativePath, "file")) return fsSuccess(this.singleEvent(root));
		if (options.entryBudget.remaining === 0) {
			return fsSuccess(this.singleEvent(root, { type: "skip", path: root.displayPath, reason: "entry-limit" }));
		}
		const visibility = await this.dependencies.visibility.evaluate(root, "search");
		if (!visibility.ok) return visibility;
		const metadata = await this.metadata.stat(root);
		if (!metadata.ok) return metadata;
		const event: DiscoveryEntryEvent = {
			type: "entry", ref: root, relativePath, snapshot: toFileSnapshot(metadata.value),
		};
		return fsSuccess(this.singleEvent(root, event));
	}

	private async openDirectory<T extends object>(
		root: DirectoryRef,
		options: DiscoveryOptions,
		selector: GlobSelector | undefined,
		resolve: ResolveEntry<T>,
	): Promise<FsResult<AsyncIterable<WalkEvent<T>>>> {
		if (selector?.staticDirectoryPrefix !== undefined) {
			const visibility = await this.dependencies.visibility.evaluate(root, "search");
			if (!visibility.ok) return visibility;
		}
		const start = await this.resolveStart(root, selector?.staticDirectoryPrefix);
		if (!start.ok) return start;
		if (start.value === undefined) return fsSuccess(this.singleEvent(root));
		if ("type" in start.value) return fsSuccess(this.singleEvent(root, start.value));
		if (options.maxDepth !== undefined && start.value.depthOffset > options.maxDepth) {
			return fsSuccess(this.singleEvent(root, { type: "skip", path: start.value.root.displayPath, reason: "depth-limit" }));
		}
		const visibility = await this.dependencies.visibility.evaluate(start.value.root, "search");
		if (!visibility.ok) return visibility;
		const bypassVisibility = visibility.value.ignored;
		const entries = await readDirectory(this.dependencies, start.value.root, bypassVisibility);
		if (!entries.ok) return entries;
		const walker = new DirectoryWalker(this.dependencies, options, selector, resolve);
		return fsSuccess(walker.walk(root, start.value, entries.value, bypassVisibility));
	}

	private async resolveStart(root: DirectoryRef, prefix: string | undefined): Promise<FsResult<DirectoryStart | DiscoverySkipEvent | undefined>> {
		if (prefix === undefined) return fsSuccess({ root, depthOffset: 0, relativePrefix: "" });
		const segments = prefix.split("/");
		let current = root;
		for (const segment of segments) {
			const child = await this.dependencies.namespace.resolveChild(current, segment);
			if (!child.ok) {
				if (child.error.code === "not-found" || child.error.code === "not-directory" || child.error.code === "not-file") return fsSuccess(undefined);
				return child;
			}
			if (child.value.ref.kind === "symlink") {
				return fsSuccess({ type: "skip", path: child.value.ref.displayPath, reason: "symlink" });
			}
			if (child.value.ref.kind !== "directory") return fsSuccess(undefined);
			current = child.value.ref;
		}
		return fsSuccess({ root: current, depthOffset: segments.length, relativePrefix: prefix });
	}
}

class DirectoryWalker<T extends object> {
	constructor(
		private readonly dependencies: DiscoveryDependencies,
		private readonly options: DiscoveryOptions,
		private readonly selector: GlobSelector | undefined,
		private readonly resolve: ResolveEntry<T>,
	) {}

	async *walk(root: DirectoryRef, start: DirectoryStart, entries: readonly NativeDirectoryEntry[], bypassVisibility: boolean): AsyncGenerator<WalkEvent<T>> {
		if (this.dependencies.context.signal.aborted) {
			yield abortedEvent(root.displayPath);
			return;
		}
		let nextLevel: DirectoryStart[] = [];
		if ((yield* this.walkDirectory(start, entries, bypassVisibility, nextLevel)) === "stop") return;
		while (nextLevel.length > 0) {
			const level = nextLevel;
			nextLevel = [];
			// 队列只保存目录引用，出队时按小批次读取，避免缓存整层目录的条目。
			for (let start = 0; start < level.length; start += DIRECTORY_ENTRY_CONCURRENCY) {
				const batch = await Promise.all(level.slice(start, start + DIRECTORY_ENTRY_CONCURRENCY).map(async (directory) => ({
					directory, entries: await readDirectory(this.dependencies, directory.root, bypassVisibility),
				})));
				for (const { directory, entries: children } of batch) {
					if (!children.ok) {
						yield { type: "error", path: directory.root.displayPath, error: children.error };
						if (children.error.code === "aborted") return;
						continue;
					}
					if ((yield* this.walkDirectory(directory, children.value, bypassVisibility, nextLevel)) === "stop") return;
				}
			}
		}
	}

	private async *walkDirectory(
		{ root: directory, depthOffset, relativePrefix }: DirectoryStart,
		entries: readonly NativeDirectoryEntry[],
		bypassVisibility: boolean,
		nextLevel: DirectoryStart[],
	): AsyncGenerator<WalkEvent<T>, "stop" | void> {
		const depth = depthOffset + 1;
		if (this.options.maxDepth !== undefined && depth > this.options.maxDepth) {
			if (entries.length > 0) yield { type: "skip", path: directory.displayPath, reason: "depth-limit" };
			return;
		}
		const { entryBudget } = this.options;
		const sorted = [...entries].sort((left, right) => compareLogicalPath(left.name, right.name));
		for (let start = 0; start < sorted.length;) {
			if (this.dependencies.context.signal.aborted) {
				yield abortedEvent(directory.displayPath);
				return "stop";
			}
			const batchSize = Math.max(1, Math.min(DIRECTORY_ENTRY_CONCURRENCY, entryBudget.remaining));
			const batch = await Promise.all(sorted.slice(start, start + batchSize).map(async entry => {
				const relativePath = relativePrefix === "" ? entry.name : `${relativePrefix}/${entry.name}`;
				return { relativePath, prepared: await this.prepareChild(directory, entry, relativePath, bypassVisibility) };
			}));
			start += batchSize;
			for (const { relativePath, prepared } of batch) {
				if (this.dependencies.context.signal.aborted) {
					yield abortedEvent(directory.displayPath);
					return "stop";
				}
				if (prepared.type === "blocked") {
					yield { type: "skip", path: prepared.path, reason: "blocked" };
					continue;
				}
				// 受阻条目不计入扫描预算，glob 未命中的条目仍消耗预算。
				if (entryBudget.remaining === 0) {
					yield { type: "skip", path: directory.displayPath, reason: "entry-limit" };
					return "stop";
				}
				entryBudget.remaining -= 1;
				if (prepared.type === "error") {
					yield { type: "error", path: prepared.error.path, error: prepared.error };
					if (prepared.error.code === "aborted") return "stop";
					continue;
				}
				if (prepared.type === "symlink") {
					yield { type: "skip", path: prepared.ref.displayPath, reason: "symlink" };
					continue;
				}
				const { ref, visibility, relativePath: selectedPath } = prepared;
				if (visibility.ignored) {
					yield { type: "skip", path: ref.displayPath, reason: "ignored" };
					if (ref.kind !== "directory" || visibility.prune) continue;
				} else if (ref.kind === "file" || ref.kind === "directory") {
					if (selectedPath === undefined) {
						yield { type: "error", path: ref.displayPath,
							error: { code: "invalid-path", message: "Discovered path is outside its root.", path: ref.displayPath } };
					} else if (this.selector === undefined || this.selector.matches(selectedPath, ref.kind)) {
						yield { type: "entry", ref, relativePath: selectedPath, ...prepared.fields };
					}
				}
				if (ref.kind === "directory") {
					nextLevel.push({ root: ref, depthOffset: depth, relativePrefix: relativePath });
				}
			}
		}
	}

	private async prepareChild(directory: DirectoryRef, entry: NativeDirectoryEntry, relativePath: string, bypassVisibility: boolean): Promise<PreparedChild<T>> {
		const child = await this.resolve(directory, entry, relativePath);
		if (!child.ok) return child.error.code === "blocked"
			? { type: "blocked", path: child.error.path } : { type: "error", error: child.error };
		const { ref } = child.value;
		if (ref.kind === "symlink") return { type: "symlink", ref };
		const visibility = bypassVisibility ? fsSuccess({ ignored: false, prune: false }) : await this.dependencies.visibility.evaluate(ref, "search");
		if (!visibility.ok) return { type: "error", error: visibility.error };
		return { type: "entry", ...child.value, visibility: visibility.value };
	}
}

async function readDirectory(
	dependencies: DiscoveryDependencies,
	directory: DirectoryRef,
	bypassVisibility: boolean,
): Promise<FsResult<readonly NativeDirectoryEntry[]>> {
	const identity = nativeIdentity(dependencies.namespace, directory);
	if (!identity.ok) return identity;
	try {
		const entries = await dependencies.native.readdir(identity.value.nativePath, dependencies.context);
		if (bypassVisibility) return fsSuccess(entries);
		const prepared = await dependencies.visibility.prepareDirectory(directory, entries);
		return prepared.ok ? fsSuccess(entries) : prepared;
	} catch (error) {
		return fsFailure(mapNativeError(error, directory.displayPath));
	}
}

function compileGlob(input: string, rootPath: string): FsResult<GlobSelector> {
	const slashed = input.replaceAll("\\", "/");
	if (slashed.startsWith("/") || /^[A-Za-z]:\//u.test(slashed)) {
		return fsFailure({ code: "invalid-path", message: "Discovery glob must be relative to its root.", path: rootPath });
	}
	let pattern = slashed.replace(/\/{2,}/gu, "/");
	while (pattern.startsWith("./")) pattern = pattern.slice(2);
	if (pattern.length === 0 || pattern.split("/").some((segment) => segment === "..")) {
		return fsFailure({ code: "invalid-path", message: "Discovery glob must not escape its root.", path: rootPath });
	}
	try {
		const matcher = picomatch(pattern, { dot: true, nonegate: true });
		const matchBasename = !pattern.includes("/");
		const staticDirectoryPrefix = matchBasename ? undefined : extractStaticDirectoryPrefix(pattern);
		return fsSuccess({
			...(staticDirectoryPrefix === undefined ? {} : { staticDirectoryPrefix }),
			matches(relativePath, kind) {
				const target = matchBasename ? path.posix.basename(relativePath) : relativePath;
				return matcher(target) || (kind === "directory" && matcher(`${target}/`));
			},
		});
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return fsFailure({ code: "invalid-path", message: error.message, path: rootPath });
	}
}

function extractStaticDirectoryPrefix(pattern: string): string | undefined {
	const scanned = picomatch.scan(pattern);
	const base = scanned.base.replaceAll("\\", "/").replace(/^\.\//u, "").replace(/\/{2,}/gu, "/");
	if (base.length === 0) return undefined;
	if (scanned.isGlob) return base;
	const separator = base.lastIndexOf("/");
	return separator <= 0 ? undefined : base.slice(0, separator);
}

function aborted(pathname: string): FsResult<never> {
	return fsFailure({ code: "aborted", message: "Operation aborted.", path: pathname });
}

function abortedEvent(pathname: string): DiscoveryErrorEvent {
	return { type: "error", path: pathname, error: { code: "aborted", message: "Operation aborted.", path: pathname } };
}
