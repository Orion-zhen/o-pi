import path from "node:path";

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
import { fsFailure, fsSuccess, type FsOperationContext, type FsResult } from "../contracts/result.ts";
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
import type { NativeMetadata } from "../contracts/native.ts";
import type { NodeNativeFileSystem } from "../platform/node/native-filesystem.ts";
import { isNativeError, mapNativeError } from "./native-error.ts";

interface WorkspaceNamespaceOptions {
	readonly workspaceRoot: string;
	readonly blockedPaths: readonly string[];
	readonly pathAccess?: FilesystemPathAccess;
	readonly homeDirectory: string;
	readonly native: NodeNativeFileSystem;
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

interface ResolvedExistingPath {
	readonly ref: ExistingRef;
	readonly identity: NativePathIdentity;
	readonly metadata: NativeMetadata;
}

export interface ResolvedTargetPath {
	readonly target: TargetRef;
	readonly identity: NativePathIdentity;
	readonly existing?: ExistingRef;
}

export type WorkspaceNamespace = NamespacePaths & {
	readonly root: DirectoryRef;
	readonly rootIdentity: NativePathIdentity;
};

export async function createWorkspaceNamespace(options: WorkspaceNamespaceOptions): Promise<FsResult<WorkspaceNamespace>> {
	const paths = new NamespacePaths(options);
	const root = await paths.resolveExistingPath(".", true);
	if (!root.ok) return root;
	const { ref, identity } = root.value;
	if (ref.kind !== "directory") return fsFailure({ code: "not-directory", message: "Path is not a directory.", path: ref.displayPath });
	return fsSuccess(Object.assign(paths, { root: ref, rootIdentity: identity }));
}

class NamespacePaths implements PathOperations {
	readonly native: NodeNativeFileSystem;
	readonly context: FsOperationContext;
	readonly homeDirectory: string;
	private readonly workspaceRoot: string;
	private readonly refs = new WeakMap<PathRef, NativePathIdentity>();
	private readonly blockedPaths: CompiledPathRuleMatcher;
	private readonly mounts: readonly FilesystemMount[];
	private readonly managedSchemes: ReadonlySet<string>;

	constructor(options: WorkspaceNamespaceOptions) {
		this.native = options.native;
		this.context = options.context;
		this.homeDirectory = options.homeDirectory;
		this.workspaceRoot = path.resolve(options.workspaceRoot);
		this.mounts = options.pathAccess?.mounts ?? [];
		this.managedSchemes = new Set(options.pathAccess?.managedSchemes);
		this.blockedPaths = new CompiledPathRuleMatcher(options.blockedPaths, options.homeDirectory, path);
	}

	resolveExisting(input: string, options: ResolveExistingOptions & { readonly expected: "file" }): Promise<FsResult<FileRef>>;
	resolveExisting(input: string, options: ResolveExistingOptions & { readonly expected: "directory" }): Promise<FsResult<DirectoryRef>>;
	resolveExisting(input: string, options: ResolveExistingOptions & { readonly expected: "any" }): Promise<FsResult<ExistingRef>>;
	async resolveExisting(input: string, { expected, followFinalSymlink }: ResolveExistingOptions): Promise<FsResult<ExistingRef>> {
		const resolved = await this.resolveExistingPath(input, followFinalSymlink);
		if (!resolved.ok) return resolved;
		const { ref } = resolved.value;
		if (expected === "file" && ref.kind !== "file") {
			return fsFailure({ code: "not-file", message: "Path is not a regular file.", path: ref.displayPath });
		}
		if (expected === "directory" && ref.kind !== "directory") {
			return fsFailure({ code: "not-directory", message: "Path is not a directory.", path: ref.displayPath });
		}
		return fsSuccess(ref);
	}

	async resolveExistingPath(input: string, followFinalSymlink: boolean): Promise<FsResult<ResolvedExistingPath>> {
		const resolved = this.authorizeInput(input);
		if (!resolved.ok) return resolved;
		const lexical = resolved.value;
		const { native, context } = this;
		try {
			const entry = await native.lstat(lexical.absolutePath, context);
			const preserveLink = entry.kind === "symlink" && !followFinalSymlink;
			const realpath = native.realpath(lexical.absolutePath, context);
			const canonicalPath = preserveLink ? await realpath.catch(skipMissing) ?? lexical.absolutePath : await realpath;
			const access = this.validateAccess(lexical, canonicalPath, "canonical");
			if (!access.ok) return access;
			const metadata = entry.kind === "symlink" && followFinalSymlink ? await native.stat(canonicalPath, context) : entry;
			const identity = this.nativeIdentity(lexical, canonicalPath, preserveLink ? lexical.absolutePath : canonicalPath);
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
		const resolved = this.authorizeInput(input);
		if (!resolved.ok) return resolved;
		const lexical = resolved.value;
		const { native, context } = this;
		try {
			const entry = await native.lstat(lexical.absolutePath, context).catch(skipMissing);
			if (!entry) return await this.resolveMissingTarget(lexical.absolutePath, lexical);
			const canonicalPath = await native.realpath(lexical.absolutePath, context).catch(skipMissing);
			if (canonicalPath === undefined) {
				if (entry.kind === "symlink") return await this.resolveDanglingSymlinkTarget(lexical);
				return fsFailure({ code: "not-found", message: "Path does not exist.", path: lexical.displayPath });
			}
			const access = this.validateAccess(lexical, canonicalPath, "canonical");
			if (!access.ok) return access;
			const kind = entry.kind === "symlink" ? (await native.stat(canonicalPath, context)).kind : entry.kind;
			return fsSuccess(this.createTargetPath(lexical, canonicalPath, kind));
		} catch (error) {
			return fsFailure(mapNativeError(error, lexical.displayPath));
		}
	}

	relative(parent: DirectoryRef, candidate: ExistingRef | TargetRef): string | undefined {
		const parentIdentity = this.refs.get(parent);
		const candidateIdentity = this.refs.get(candidate);
		if (parentIdentity === undefined || candidateIdentity === undefined
			|| parentIdentity.mount !== candidateIdentity.mount) return undefined;
		const relative = relativePathWithin(parentIdentity.canonicalPath, candidateIdentity.canonicalPath, path);
		return relative === "." ? "" : relative;
	}

	isWithin(parent: DirectoryRef, candidate: ExistingRef | TargetRef): boolean {
		return this.relative(parent, candidate) !== undefined;
	}

	async resolveChild(parent: DirectoryRef, name: string): Promise<FsResult<ResolvedExistingPath>> {
		const child = this.childPath(parent, name);
		return child.ok ? this.resolveExistingPath(child.value.input, false) : child;
	}

	projectListedChild(parent: DirectoryRef, name: string, kind: "file" | "directory"): FsResult<FileRef | DirectoryRef> {
		if (this.context.signal.aborted) {
			return fsFailure({ code: "aborted", message: "Operation aborted.", path: parent.displayPath });
		}
		const child = this.childPath(parent, name);
		if (!child.ok) return child;
		const resolved = this.authorizeInput(child.value.input);
		if (!resolved.ok) return resolved;
		const canonicalPath = path.join(child.value.parent.canonicalPath, name);
		const access = this.validateAccess(resolved.value, canonicalPath, "canonical");
		if (!access.ok) return access;
		const identity = this.nativeIdentity(resolved.value, canonicalPath, path.join(child.value.parent.nativePath, name));
		return fsSuccess(this.createExistingRef(kind, resolved.value, identity));
	}

	private childPath(parent: DirectoryRef, name: string): FsResult<{ parent: NativePathIdentity; input: string }> {
		const identity = this.refs.get(parent);
		if (!identity || !name || name === "." || name === ".." || path.basename(name) !== name) {
			return fsFailure({ code: "invalid-path", message: "Directory entry is invalid.", path: parent.displayPath });
		}
		const input = identity.mount ? `${identity.namespacePath}/${name}` : path.join(identity.namespacePath, name);
		return fsSuccess({ parent: identity, input });
	}

	getNativeIdentity(ref: ExistingRef | TargetRef): NativePathIdentity | undefined {
		return this.refs.get(ref);
	}

	identityFor(ref: ExistingRef): FsResult<NativePathIdentity> {
		const identity = this.refs.get(ref);
		return identity ? fsSuccess(identity) : fsFailure({
			code: "invalid-path", message: "Path reference does not belong to this filesystem.", path: ref.displayPath,
		});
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
				absolutePath: path.join(mount.nativeRoot, ...segments),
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
		const expanded = expandHomePath(input, this.homeDirectory, path);
		const absolutePath = path.resolve(this.workspaceRoot, expanded);
		const workspacePath = relativePathWithin(this.workspaceRoot, absolutePath, path);
		const displayPath = workspacePath
			?? (path.isAbsolute(expanded) ? path.normalize(absolutePath) : normalizeLogicalPath(path.relative(this.workspaceRoot, absolutePath), path));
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
		const workspacePath = relativePathWithin(this.workspaceRoot, canonicalPath, path);
		return {
			displayPath: workspacePath ?? path.normalize(canonicalPath),
			absolutePath: canonicalPath,
		};
	}

	private nativeIdentity(lexical: LexicalPathIdentity, canonicalPath: string, nativePath = canonicalPath): NativePathIdentity {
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
		if (!lexical.mount || relativePathWithin(lexical.mount.nativeRoot, candidate, path) !== undefined) return fsSuccess(undefined);
		return fsFailure({
			code: "access-denied",
			message: "Mounted path escapes its authorized root.",
			path: lexical.displayPath,
		});
	}

	private async resolveDanglingSymlinkTarget(lexical: LexicalPathIdentity): Promise<FsResult<ResolvedTargetPath>> {
		const { native, context } = this;
		const visited = new Set<string>();
		let target = lexical.absolutePath;
		while (!visited.has(target)) {
			visited.add(target);
			const link = await native.readlink(target, context);
			target = path.resolve(path.dirname(target), link);
			const entry = await native.lstat(target, context).catch(skipMissing);
			if (!entry) return this.resolveMissingTarget(target, lexical);
			if (entry.kind === "symlink") continue;
			const canonicalPath = await native.realpath(target, context);
			const access = this.validateAccess(lexical, canonicalPath, "canonical");
			if (!access.ok) return access;
			return fsSuccess(this.createTargetPath(lexical, canonicalPath, entry.kind));
		}
		return fsFailure({ code: "invalid-path", message: "Symbolic link cycle cannot be resolved.", path: lexical.displayPath });
	}

	private async resolveMissingTarget(target: string, lexical: LexicalPathIdentity): Promise<FsResult<ResolvedTargetPath>> {
		const { native, context } = this;
		let parent = path.dirname(target);
		let canonicalParent = await native.realpath(parent, context).catch(skipMissing);
		while (canonicalParent === undefined) {
			const next = path.dirname(parent);
			if (next === parent) return fsFailure({ code: "not-found", message: "Path does not exist.", path: lexical.displayPath });
			parent = next;
			canonicalParent = await native.realpath(parent, context).catch(skipMissing);
		}
		const metadata = await native.stat(canonicalParent, context);
		if (metadata.kind !== "directory") {
			return fsFailure({ code: "not-directory", message: "Writable parent is not a directory.", path: lexical.displayPath });
		}
		const access = this.validateAccess(lexical, canonicalParent, "parent");
		if (!access.ok) return access;
		const canonicalPath = path.resolve(canonicalParent, path.relative(parent, target));
		const targetAccess = this.validateNamespaceAccess(lexical, canonicalPath);
		if (!targetAccess.ok) return targetAccess;
		return fsSuccess(this.createTargetPath(lexical, canonicalPath));
	}

	private createExistingRef<K extends ExistingPathKind>(kind: K, identity: PathIdentity, nativeIdentity: NativePathIdentity) {
		return this.registerRef({
			kind,
			displayPath: identity.displayPath,
			...(identity.workspacePath === undefined ? {} : { workspacePath: identity.workspacePath }),
		}, nativeIdentity);
	}

	private createTargetPath(lexical: LexicalPathIdentity, canonicalPath: string, existingKind?: ExistingPathKind): ResolvedTargetPath {
		const identity = this.nativeIdentity(lexical, canonicalPath);
		const target = this.registerRef({
			kind: "target" as const,
			displayPath: lexical.displayPath,
			...(lexical.workspacePath === undefined ? {} : { workspacePath: lexical.workspacePath }),
		}, identity);
		if (!existingKind) return { target, identity };
		return { target, identity, existing: this.createExistingRef(existingKind, lexical, identity) };
	}

	private registerRef<TRef extends PathRef>(
		ref: TRef,
		identity: NativePathIdentity,
	): TRef {
		this.refs.set(ref, identity);
		return ref;
	}
}

function skipMissing(error: unknown): undefined {
	if (!isNativeError(error, "not-found")) throw error;
	return undefined;
}
