import path from "node:path";

import type { DirectoryRef, ExistingRef } from "../../contracts/path.ts";
import { fsFailure, fsSuccess, type FsResult } from "../../contracts/result.ts";
import type {
	VisibilityAnnotation,
	VisibilityDirectoryEntry,
	VisibilityOperations,
	VisibilityPolicy,
} from "../../contracts/visibility.ts";
import type { WorkspaceNamespace } from "../../kernel/namespace.ts";
import { mapNativeError, skipNativeIoError } from "../../kernel/native-error.ts";
import { VisibilityEvaluator } from "./evaluator.ts";
import type { GitTrackedFilesLoader } from "./git-tracked-files.ts";
import type { VisibilityRuleFile } from "./model.ts";
import { compileBaseVisibilityRules, compileVisibilityRuleFiles } from "./rule-compiler.ts";

/** 按目录增量加载规则，同一次调用中只读取一次。 */
export class IncrementalVisibilityOperations implements VisibilityOperations {
	private readonly prepared = new Map<string, Promise<FsResult<void>>>();
	private readonly directoryRules: boolean;
	private initialization?: Promise<VisibilityEvaluator>;

	constructor(
		private readonly namespace: WorkspaceNamespace,
		private readonly policy: VisibilityPolicy,
		private readonly loader: GitTrackedFilesLoader,
	) {
		this.directoryRules = policy.ignore.gitignore.enabled || policy.ignore.piignore.enabled;
	}

	private get evaluator(): Promise<VisibilityEvaluator> {
		return this.initialization ??= this.createEvaluator();
	}

	private async createEvaluator(): Promise<VisibilityEvaluator> {
		const { namespace, policy } = this;
		const { gitignore, builtinProfile } = policy.ignore;
		const mode = gitignore.enabled && gitignore.trackedFilesBypass ? "tracked" : "config";
		const git = this.directoryRules || builtinProfile !== "none"
			? await this.loader.load(namespace.rootIdentity.canonicalPath, mode, namespace.context.signal)
			: undefined;
		const caseInsensitive = git?.ignoreCase ?? (process.platform === "win32" || process.platform === "darwin");
		const base = compileBaseVisibilityRules(policy.ignore, caseInsensitive);
		return new VisibilityEvaluator(base, git?.paths ?? new Set(), policy, caseInsensitive, namespace.homeDirectory, path);
	}

	async evaluate(ref: ExistingRef): Promise<FsResult<VisibilityAnnotation>> {
		if (this.namespace.context.signal.aborted) return aborted(ref.displayPath);
		const identity = this.namespace.identityFor(ref);
		if (!identity.ok) return identity;
		const prepared = await this.prepareParentRules(ref);
		if (!prepared.ok) return prepared;
		try {
			const evaluator = await this.evaluator;
			if (this.namespace.context.signal.aborted) return aborted(ref.displayPath);
			return fsSuccess(evaluator.evaluate(ref, identity.value.lexicalPath));
		} catch (error) {
			return fsFailure(mapNativeError(error, ref.displayPath));
		}
	}

	async prepareDirectory(directory: DirectoryRef, entries: readonly VisibilityDirectoryEntry[]): Promise<FsResult<void>> {
		if (this.namespace.context.signal.aborted) return aborted(directory.displayPath);
		const parents = await this.prepareParentRules(directory);
		return parents.ok ? this.ensureDirectoryPrepared(directory, entries) : parents;
	}

	private async prepareParentRules(ref: ExistingRef): Promise<FsResult<void>> {
		const workspacePath = ref.workspacePath;
		if (!this.directoryRules || workspacePath === undefined || workspacePath === ".") return fsSuccess(undefined);
		const parent = path.posix.dirname(workspacePath);
		const pending = this.prepared.get(parent);
		if (pending !== undefined) return pending;

		let current = this.namespace.root;
		if (parent !== ".") {
			for (const segment of parent.split("/")) {
				const prepared = await this.ensureDirectoryPrepared(current);
				if (!prepared.ok) return prepared;
				const resolved = await this.namespace.resolveChild(current, segment);
				if (!resolved.ok) return resolved.error.code === "aborted" ? resolved : fsSuccess(undefined);
				if (resolved.value.ref.kind !== "directory") return fsSuccess(undefined);
				current = resolved.value.ref;
			}
		}
		return this.ensureDirectoryPrepared(current);
	}

	private async ensureDirectoryPrepared(directory: DirectoryRef, entries?: readonly VisibilityDirectoryEntry[]): Promise<FsResult<void>> {
		const key = directory.workspacePath;
		if (key === undefined) return fsSuccess(undefined);
		const identity = this.namespace.identityFor(directory);
		if (!identity.ok) return identity;
		if (!this.directoryRules) return fsSuccess(undefined);
		const cached = this.prepared.get(key);
		if (cached !== undefined) return cached;
		// 在等待 I/O 前登记整个加载任务，并在同一处处理失败和失效。
		const pending = this.loadDirectoryRules(identity.value.nativePath, key, entries).then(
			() => fsSuccess(undefined),
			(error: unknown) => {
				this.prepared.delete(key);
				return fsFailure(mapNativeError(error, directory.displayPath));
			},
		);
		this.prepared.set(key, pending);
		return pending;
	}

	private async loadDirectoryRules(nativeDirectory: string, baseDirectory: string, entries?: readonly VisibilityDirectoryEntry[]): Promise<void> {
		const { native, context } = this.namespace;
		entries ??= await native.readdir(nativeDirectory, context).catch(skipNativeIoError);
		if (!entries) return;
		const files: VisibilityRuleFile[] = [];
		for (const sourceType of ["gitignore", "piignore"] as const) {
			if (!this.policy.ignore[sourceType].enabled) continue;
			const name = `.${sourceType}`;
			if (!entries.some(entry => entry.kind === "file" && entry.name === name)) continue;
			const absolutePath = path.join(nativeDirectory, name);
			const metadata = await native.lstat(absolutePath, context).catch(skipNativeIoError);
			if (metadata?.kind !== "file") continue;
			files.push({ sourceType, sourcePath: path.posix.join(baseDirectory, name), absolutePath, baseDirectory });
		}
		if (files.length === 0) return;
		const evaluator = await this.evaluator;
		evaluator.addRules(await compileVisibilityRuleFiles(native, files, evaluator.caseInsensitive, context));
	}
}

function aborted(pathname: string): FsResult<never> {
	return fsFailure({ code: "aborted", message: "Operation aborted.", path: pathname });
}
