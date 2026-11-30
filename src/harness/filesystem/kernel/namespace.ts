import type path from "node:path";

import type { FilesystemMount, FilesystemPathAccess } from "../contracts/access.ts";
import type {
	DirectoryRef,
	ExistingPathKind,
	ExistingRef,
	FileRef,
	PathOperations,
	PathRef,
	ResolveExistingOptions,
	TargetRef,
} from "../contracts/path.ts";
import { fsFailure, fsSuccess, type FsError, type FsOperationContext, type FsResult } from "../contracts/result.ts";
import {
	expandHomePath,
	isValidMountSegment,
	normalizeMountRoot,
	normalizeLogicalPath,
	relativePathWithin,
	CompiledPathRuleMatcher,
	type AccessCheckPhase,
	type PathIdentity,
} from "./access-policy.ts";
import type { NativeFileSystem, NativeMetadata, NativePathKind } from "../contracts/native.ts";
import { isNativeError, mapNativeError } from "./native-error.ts";

export interface WorkspaceNamespaceOptions {
	readonly pathApi: typeof path.posix;
	readonly workspaceRoot: string;
	readonly blockedPaths: readonly string[];
	readonly pathAccess?: FilesystemPathAccess;
	readonly homeDirectory: string;
	readonly native: NativeFileSystem;
	readonly context: FsOperationContext;
}

export interface NativePathIdentity {
	readonly nativePath: string;
	readonly canonicalPath: string;
	readonly lexicalPath: string;
	readonly namespacePath: string;
	readonly mount?: FilesystemMount;
}

type LexicalPathIdentity = PathIdentity & {
	readonly namespacePath: string;
	readonly mount?: FilesystemMount;
};

/** Host-only bridge. Tool commands must use opaque refs instead. */
export interface ResolvedExistingPath<TRef extends ExistingRef = ExistingRef> {
	readonly ref: TRef;
	readonly identity: NativePathIdentity;
	readonly metadata: NativeMetadata;
}

export type ResolvedTargetPath =
	| {
		readonly target: TargetRef & { readonly existingKind?: undefined };
		readonly identity: NativePathIdentity;
	}
	| {
		readonly target: TargetRef & { readonly existingKind: ExistingPathKind };
		readonly identity: NativePathIdentity;
		readonly existing: ExistingRef;
	};

export interface WorkspaceNamespaceBridge {
	readonly pathApi: typeof path.posix;
	getNativeIdentity(ref: ExistingRef | TargetRef): NativePathIdentity | undefined;
	resolveTargetPath(input: string): Promise<FsResult<ResolvedTargetPath>>;
	revalidateExisting(ref: ExistingRef): Promise<FsResult<ResolvedExistingPath>>;
	resolveChild(parent: DirectoryRef, name: string): Promise<FsResult<ResolvedExistingPath>>;
	/** 从已枚举的普通条目生成引用，不再读取元数据。 */
	projectListedChild(parent: DirectoryRef, name: string, kind: "file" | "directory"): FsResult<FileRef | DirectoryRef>;
}

export interface WorkspaceNamespaceKernel {
	readonly homeDirectory: string;
	readonly root: DirectoryRef;
	readonly rootIdentity: NativePathIdentity;
	readonly paths: PathOperations;
	readonly bridge: WorkspaceNamespaceBridge;
}

export async function createWorkspaceNamespace(options: WorkspaceNamespaceOptions): Promise<FsResult<WorkspaceNamespaceKernel>> {
	const { pathApi: paths, homeDirectory } = options;
	const workspaceRoot = paths.resolve(options.workspaceRoot);
	const operations = new NamespacePathOperations(paths, {
		workspaceRoot, homeDirectory,
		blockedPaths: options.blockedPaths,
		...(options.pathAccess === undefined ? {} : { pathAccess: options.pathAccess }),
		native: options.native,
		context: options.context,
	});
	const rootResult = await operations.resolveExistingPath(
		".",
		{ expected: "directory", followFinalSymlink: true },
	);
	if (!rootResult.ok) return rootResult;
	return fsSuccess({
		homeDirectory,
		root: rootResult.value.ref,
		rootIdentity: rootResult.value.identity,
		paths: operations,
		bridge: operations,
	});
}

class NamespacePathOperations implements PathOperations, WorkspaceNamespaceBridge {
	private readonly refs = new WeakMap<PathRef, NativePathIdentity>();
	private readonly blockedPaths: CompiledPathRuleMatcher;
	private readonly mounts: readonly FilesystemMount[];
	private readonly managedSchemes: ReadonlySet<string>;

	constructor(readonly pathApi: typeof path.posix, private readonly options: {
		readonly workspaceRoot: string;
		readonly blockedPaths: readonly string[];
		readonly pathAccess?: FilesystemPathAccess;
		readonly homeDirectory: string;
		readonly native: NativeFileSystem;
		readonly context: FsOperationContext;
	}) {
		this.mounts = options.pathAccess?.mounts ?? [];
		this.managedSchemes = new Set(options.pathAccess?.managedSchemes ?? []);
		this.blockedPaths = new CompiledPathRuleMatcher(options.blockedPaths, options.homeDirectory, this.pathApi);
	}

	resolveExisting(input: string, options: ResolveExistingOptions & { readonly expected: "file" }): Promise<FsResult<FileRef>>;
	resolveExisting(input: string, options: ResolveExistingOptions & { readonly expected: "directory" }): Promise<FsResult<DirectoryRef>>;
	resolveExisting(input: string, options: ResolveExistingOptions & { readonly expected: "any" }): Promise<FsResult<ExistingRef>>;
	async resolveExisting(
		input: string,
		options: ResolveExistingOptions,
	): Promise<FsResult<ExistingRef>> {
		const resolved = await this.resolveExistingPath(input, options);
		return resolved.ok ? fsSuccess(resolved.value.ref) : resolved;
	}

	resolveExistingPath(
		input: string,
		options: ResolveExistingOptions & { readonly expected: "directory" },
	): Promise<FsResult<ResolvedExistingPath<DirectoryRef>>>;
	resolveExistingPath(
		input: string,
		options: ResolveExistingOptions,
	): Promise<FsResult<ResolvedExistingPath>>;
	async resolveExistingPath(
		input: string,
		options: ResolveExistingOptions,
	): Promise<FsResult<ResolvedExistingPath>> {
		const context = this.options.context;
		const inspected = await this.inspectInput(input);
		if (!inspected.ok) return inspected;
		const { lexical, metadata: entry } = inspected.value;
		if (!entry) return fsFailure({ code: "not-found", message: "Path does not exist.", path: lexical.displayPath });

		const preserveLink = entry.kind === "symlink" && !options.followFinalSymlink;
		let canonicalPath: string;
		try {
			canonicalPath = await this.options.native.realpath(lexical.absolutePath, context);
		} catch (error) {
			if (!preserveLink || !isNativeError(error, "not-found")) return fsFailure(mapNativeError(error, lexical.displayPath));
			canonicalPath = lexical.absolutePath;
		}
		const access = this.validateAccess(lexical, canonicalPath, "canonical");
		if (!access.ok) return access;
		try {
			const metadata = entry.kind === "symlink" && options.followFinalSymlink ? await this.options.native.stat(canonicalPath, context) : entry;
			const error = validateExpectedKind(metadata.kind, options.expected, lexical.displayPath);
			if (error) return fsFailure(error);
			const identity = this.nativeIdentity(lexical, preserveLink ? lexical.absolutePath : canonicalPath, canonicalPath);
			return fsSuccess({ ref: this.createExistingRef(metadata.kind, lexical, identity), identity, metadata });
		} catch (error) {
			return fsFailure(mapNativeError(error, lexical.displayPath));
		}
	}

	async resolveTarget(input: string): Promise<FsResult<TargetRef>> {
		const resolved = await this.resolveTargetPath(input);
		return resolved.ok ? fsSuccess(resolved.value.target) : resolved;
	}

	async resolveTargetPath(input: string): Promise<FsResult<ResolvedTargetPath>> {
		const context = this.options.context;
		const inspected = await this.inspectInput(input);
		if (!inspected.ok) return inspected;
		const { lexical, metadata } = inspected.value;
		if (!metadata) return this.resolveMissingTarget(lexical.absolutePath, lexical);

		let canonicalPath: string;
		try {
			canonicalPath = await this.options.native.realpath(lexical.absolutePath, context);
		} catch (error) {
			if (metadata.kind === "symlink" && isNativeError(error, "not-found")) return this.resolveDanglingSymlinkTarget(lexical);
			return fsFailure(mapNativeError(error, lexical.displayPath));
		}
		const access = this.validateAccess(lexical, canonicalPath, "canonical");
		if (!access.ok) return access;
		try {
			const kind = metadata.kind === "symlink" ? (await this.options.native.stat(canonicalPath, context)).kind : metadata.kind;
			return fsSuccess(this.createTargetPath(lexical, kind, this.nativeIdentity(lexical, canonicalPath, canonicalPath)));
		} catch (error) {
			return fsFailure(mapNativeError(error, lexical.displayPath));
		}
	}

	relative(parent: DirectoryRef, candidate: ExistingRef | TargetRef): string | undefined {
		const parentIdentity = this.refs.get(parent);
		const candidateIdentity = this.refs.get(candidate);
		if (parentIdentity === undefined || candidateIdentity === undefined
			|| parentIdentity.mount !== candidateIdentity.mount) return undefined;
		const relative = relativePathWithin(parentIdentity.canonicalPath, candidateIdentity.canonicalPath, this.pathApi);
		return relative === "." ? "" : relative;
	}

	isWithin(parent: DirectoryRef, candidate: ExistingRef | TargetRef): boolean {
		return this.relative(parent, candidate) !== undefined;
	}

	async revalidateExisting(
		ref: ExistingRef,
	): Promise<FsResult<ResolvedExistingPath>> {
		const stored = this.refs.get(ref);
		if (stored === undefined) {
			return fsFailure({ code: "invalid-path", message: "Path does not belong to this filesystem.", path: ref.displayPath });
		}
		return this.resolveExistingPath(stored.namespacePath, { expected: "any", followFinalSymlink: true });
	}

	async resolveChild(parent: DirectoryRef, name: string): Promise<FsResult<ResolvedExistingPath>> {
		const parentIdentity = this.refs.get(parent);
		if (parentIdentity === undefined || name.length === 0 || name === "." || name === ".." || this.pathApi.basename(name) !== name) {
			return fsFailure({ code: "invalid-path", message: "Directory entry is invalid.", path: parent.displayPath });
		}
		return await this.resolveExistingPath(
			childNamespacePath(parentIdentity, name, this.pathApi),
			{ expected: "any", followFinalSymlink: false },
		);
	}

	projectListedChild(
		parent: DirectoryRef,
		name: string,
		kind: "file" | "directory",
	): FsResult<FileRef | DirectoryRef> {
		const context = this.options.context;
		const parentIdentity = this.refs.get(parent);
		if (context.signal.aborted) {
			return fsFailure({ code: "aborted", message: "Operation aborted.", path: parent.displayPath });
		}
		if (parentIdentity === undefined || name.length === 0 || name === "." || name === ".." || this.pathApi.basename(name) !== name) {
			return fsFailure({ code: "invalid-path", message: "Directory entry is invalid.", path: parent.displayPath });
		}
		const namespacePath = childNamespacePath(parentIdentity, name, this.pathApi);
		const resolved = this.authorizeInput(namespacePath);
		if (!resolved.ok) return resolved;
		const lexical = resolved.value;
		const canonicalPath = this.pathApi.join(parentIdentity.canonicalPath, name);
		const canonicalAccess = this.validateAccess(lexical, canonicalPath, "canonical");
		if (!canonicalAccess.ok) return canonicalAccess;
		const nativeIdentity = this.nativeIdentity(lexical, this.pathApi.join(parentIdentity.nativePath, name), canonicalPath);
		return fsSuccess(this.createExistingRef(kind, lexical, nativeIdentity));
	}

	getNativeIdentity(ref: ExistingRef | TargetRef): NativePathIdentity | undefined {
		return this.refs.get(ref);
	}

	private async inspectInput(input: string): Promise<FsResult<{ lexical: LexicalPathIdentity; metadata?: NativeMetadata }>> {
		const resolved = this.authorizeInput(input);
		if (!resolved.ok) return resolved;
		const lexical = resolved.value;
		try {
			const metadata = await this.options.native.lstat(lexical.absolutePath, this.options.context);
			return fsSuccess({ lexical, metadata });
		} catch (error) {
			return isNativeError(error, "not-found") ? fsSuccess({ lexical }) : fsFailure(mapNativeError(error, lexical.displayPath));
		}
	}

	private authorizeInput(input: string): FsResult<LexicalPathIdentity> {
		const lexical = this.resolveLexical(input);
		if (!lexical.ok) return lexical;
		const access = this.validateAccess(lexical.value, lexical.value.absolutePath, "lexical");
		return access.ok ? lexical : access;
	}

	private resolveLexical(input: string): FsResult<LexicalPathIdentity> {
		if (input.length === 0) return fsFailure({ code: "invalid-path", message: "Path must not be empty.", path: input });
		if (input.includes("\0")) return fsFailure({ code: "invalid-path", message: "Path must not contain NUL bytes.", path: input });

		const mount = this.mounts.find((candidate) => input === candidate.logicalRoot || input.startsWith(`${candidate.logicalRoot}/`));
		if (mount !== undefined) {
			const logicalPath = normalizeMountRoot(input);
			const segments = logicalPath === mount.logicalRoot ? [] : logicalPath.slice(mount.logicalRoot.length + 1).split("/");
			if (!segments.every(isValidMountSegment)) {
				return fsFailure({ code: "invalid-path", message: "Mounted path syntax is invalid.", path: input });
			}
			return fsSuccess({
				displayPath: logicalPath,
				absolutePath: this.pathApi.join(mount.nativeRoot, ...segments),
				namespacePath: logicalPath,
				mount,
			});
		}

		const scheme = /^([a-z][a-z0-9+.-]*):\/\//iu.exec(input)?.[1]?.toLowerCase();
		if (scheme !== undefined) {
			return this.managedSchemes.has(scheme)
				? fsFailure({ code: "access-denied", message: "Mounted path is not authorized.", path: input })
				: fsFailure({ code: "invalid-path", message: "Resource locators are not filesystem paths.", path: input });
		}
		const expanded = expandHomePath(input, this.options.homeDirectory, this.pathApi);
		const absolutePath = this.pathApi.resolve(this.options.workspaceRoot, expanded);
		const workspacePath = relativePathWithin(this.options.workspaceRoot, absolutePath, this.pathApi);
		const displayPath = workspacePath
			?? (this.pathApi.isAbsolute(expanded) ? this.pathApi.normalize(absolutePath) : normalizeLogicalPath(this.pathApi.relative(this.options.workspaceRoot, absolutePath), this.pathApi));
		return fsSuccess({
			displayPath,
			absolutePath,
			namespacePath: absolutePath,
			...(workspacePath === undefined ? {} : { workspacePath }),
		});
	}

	private canonicalIdentity(canonicalPath: string, lexical: LexicalPathIdentity): PathIdentity {
		if (lexical.mount !== undefined) {
			return { displayPath: lexical.displayPath, absolutePath: canonicalPath };
		}
		const workspacePath = relativePathWithin(this.options.workspaceRoot, canonicalPath, this.pathApi);
		return {
			displayPath: workspacePath ?? this.pathApi.normalize(canonicalPath),
			absolutePath: canonicalPath,
			...(workspacePath === undefined ? {} : { workspacePath }),
		};
	}

	private nativeIdentity(lexical: LexicalPathIdentity, nativePath: string, canonicalPath: string): NativePathIdentity {
		return {
			nativePath,
			canonicalPath,
			lexicalPath: lexical.absolutePath,
			namespacePath: lexical.namespacePath,
			...(lexical.mount && { mount: lexical.mount }),
		};
	}

	/** 每个阶段先检查挂载授权，再匹配该阶段的 blocked path。 */
	private validateAccess(lexical: LexicalPathIdentity, candidate: string, phase: AccessCheckPhase): FsResult<void> {
		const access = this.validateNamespaceAccess(lexical, candidate);
		if (!access.ok) return access;
		const identity = phase === "lexical" ? lexical : this.canonicalIdentity(candidate, lexical);
		const matchedRule = this.blockedPaths.match(identity);
		return matchedRule === undefined ? access : fsFailure({
			code: "blocked",
			message: "Path is blocked by filesystem policy.",
			path: lexical.displayPath,
			details: { code: "BLOCKED_PATH", matchedRule, matchedPath: identity.absolutePath, phase },
		});
	}

	private validateNamespaceAccess(lexical: LexicalPathIdentity, candidate: string): FsResult<void> {
		if (lexical.mount !== undefined) {
			if (relativePathWithin(lexical.mount.nativeRoot, candidate, this.pathApi) !== undefined) return fsSuccess(undefined);
			return fsFailure({
				code: "access-denied",
				message: "Mounted path escapes its authorized root.",
				path: lexical.displayPath,
			});
		}
		return fsSuccess(undefined);
	}

	private async resolveDanglingSymlinkTarget(
		identity: LexicalPathIdentity,
	): Promise<FsResult<ResolvedTargetPath>> {
		const context = this.options.context;
		const visited = new Set<string>();
		let targetPath = identity.absolutePath;
		while (true) {
			if (visited.has(targetPath)) {
				return fsFailure({ code: "invalid-path", message: "Symbolic link cycle cannot be resolved.", path: identity.displayPath });
			}
			visited.add(targetPath);
			try {
				const linkTarget = await this.options.native.readlink(targetPath, context);
				targetPath = this.pathApi.resolve(this.pathApi.dirname(targetPath), linkTarget);
			} catch (error) {
				return fsFailure(mapNativeError(error, identity.displayPath));
			}
			let metadata: NativeMetadata;
			try {
				metadata = await this.options.native.lstat(targetPath, context);
			} catch (error) {
				if (isNativeError(error, "not-found")) return this.resolveMissingTarget(targetPath, identity);
				return fsFailure(mapNativeError(error, identity.displayPath));
			}
			if (metadata.kind === "symlink") continue;
			let canonicalPath: string;
			try {
				canonicalPath = await this.options.native.realpath(targetPath, context);
			} catch (error) {
				return fsFailure(mapNativeError(error, identity.displayPath));
			}
			const access = this.validateAccess(identity, canonicalPath, "canonical");
			if (!access.ok) return access;
			return fsSuccess(this.createTargetPath(identity, metadata.kind, this.nativeIdentity(identity, canonicalPath, canonicalPath)));
		}
	}

	private async resolveMissingTarget(
		targetPath: string,
		identity: LexicalPathIdentity,
	): Promise<FsResult<ResolvedTargetPath>> {
		const parent = await this.resolveNearestExistingParent(targetPath, identity.displayPath);
		if (!parent.ok) return parent;
		const parentAccess = this.validateAccess(identity, parent.value.canonicalPath, "parent");
		if (!parentAccess.ok) return parentAccess;
		const canonicalPath = this.pathApi.resolve(parent.value.canonicalPath, this.pathApi.relative(parent.value.lexicalPath, targetPath));
		const targetAccess = this.validateNamespaceAccess(identity, canonicalPath);
		if (!targetAccess.ok) return targetAccess;
		return fsSuccess(this.createTargetPath(
			identity,
			undefined,
			this.nativeIdentity(identity, canonicalPath, canonicalPath),
		));
	}

	private async resolveNearestExistingParent(
		targetPath: string,
		displayPath: string,
	): Promise<FsResult<{ readonly lexicalPath: string; readonly canonicalPath: string }>> {
		const context = this.options.context;
		let current = this.pathApi.dirname(targetPath);
		while (true) {
			try {
				const canonicalPath = await this.options.native.realpath(current, context);
				let metadata: NativeMetadata;
				try {
					metadata = await this.options.native.stat(canonicalPath, context);
				} catch (error) {
					return fsFailure(mapNativeError(error, displayPath));
				}
				if (metadata.kind !== "directory") {
					return fsFailure({ code: "not-directory", message: "Writable parent is not a directory.", path: displayPath });
				}
				return fsSuccess({ lexicalPath: current, canonicalPath });
			} catch (error) {
				if (!isNativeError(error, "not-found")) return fsFailure(mapNativeError(error, displayPath));
				const next = this.pathApi.dirname(current);
				if (next === current) return fsFailure(mapNativeError(error, displayPath));
				current = next;
			}
		}
	}

	private createExistingRef<K extends ExistingPathKind>(kind: K, identity: PathIdentity, nativeIdentity: NativePathIdentity) {
		return this.registerRef({
			kind,
			displayPath: identity.displayPath,
			...(identity.workspacePath === undefined ? {} : { workspacePath: identity.workspacePath }),
		}, nativeIdentity);
	}

	private createTargetPath(
		identity: PathIdentity,
		existingKind: ExistingPathKind | undefined,
		nativeIdentity: NativePathIdentity,
	): ResolvedTargetPath {
		const base = {
			kind: "target" as const,
			displayPath: identity.displayPath,
			...(identity.workspacePath === undefined ? {} : { workspacePath: identity.workspacePath }),
		};
		if (existingKind === undefined) {
			return { target: this.registerRef(base, nativeIdentity), identity: nativeIdentity };
		}
		return {
			target: this.registerRef({ ...base, existingKind }, nativeIdentity),
			identity: nativeIdentity,
			existing: this.createExistingRef(existingKind, identity, nativeIdentity),
		};
	}

	private registerRef<TRef extends PathRef>(
		ref: TRef,
		identity: NativePathIdentity,
	): TRef {
		this.refs.set(ref, identity);
		return ref;
	}
}

function childNamespacePath(parent: NativePathIdentity, name: string, paths: typeof path.posix): string {
	return parent.mount === undefined
		? paths.join(parent.namespacePath, name)
		: `${parent.namespacePath}/${name}`;
}

function validateExpectedKind(
	kind: NativePathKind,
	expected: ResolveExistingOptions["expected"],
	displayPath: string,
): FsError | undefined {
	if (expected === "file" && kind !== "file") return { code: "not-file", message: "Path is not a regular file.", path: displayPath };
	if (expected === "directory" && kind !== "directory") return { code: "not-directory", message: "Path is not a directory.", path: displayPath };
	return undefined;
}
