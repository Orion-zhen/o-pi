import type path from "node:path";
import type { FsOperationContext } from "../../contracts/result.ts";
import type { VisibilityPolicy } from "../../contracts/visibility.ts";
import type { WorkspaceNamespaceKernel } from "../../kernel/namespace.ts";
import type { NativeFileSystem } from "../../contracts/native.ts";
import { GitTrackedFilesLoader, type RunGit } from "./git-tracked-files.ts";
import {
	compileBaseVisibilityRules,
	resolveCaseInsensitive,
} from "./rule-compiler.ts";
import { IncrementalVisibilityOperations } from "./incremental-operations.ts";

/** Owns incremental runtime evaluators and shared Git state. */
export class WorkspaceVisibilityService {
	private readonly native: NativeFileSystem;
	private readonly git: GitTrackedFilesLoader;

	constructor(native: NativeFileSystem, private readonly platform: NodeJS.Platform, paths: typeof path.posix, git?: RunGit) {
		this.native = native;
		this.git = new GitTrackedFilesLoader(native, paths, git);
	}

	async createOperations(
		root: string,
		policy: VisibilityPolicy,
		namespace: WorkspaceNamespaceKernel,
		context: FsOperationContext,
	): Promise<IncrementalVisibilityOperations> {
		const tracked = await this.git.load(root, context.signal);
		const caseInsensitive = resolveCaseInsensitive(tracked.ignoreCase, this.platform);
		return new IncrementalVisibilityOperations({
			policy,
			native: this.native,
			namespace,
			tracked,
			caseInsensitive,
			base: compileBaseVisibilityRules(policy.ignore, caseInsensitive),
			context,
		});
	}

	dispose(): void {
		this.git.clear();
	}
}
