import { homedir } from "node:os";
import path from "node:path";
import type { FilesystemPathAccess } from "./contracts/access.ts";
import type { MutationReceipt } from "./contracts/mutation.ts";
import type { ExistingRef, TargetRef } from "./contracts/path.ts";
import type { FilesystemPolicy } from "./contracts/policy.ts";
import { fsFailure, fsSuccess, type FsOperationContext, type FsResult } from "./contracts/result.ts";
import type { WorkspaceFileSystem, WorkspaceIdentity } from "./contracts/workspace.ts";
import { mapNativeError } from "./kernel/native-error.ts";
import { createWorkspaceNamespace, type NativePathIdentity } from "./kernel/namespace.ts";
import { NodeNativeFileSystem } from "./platform/node/native-filesystem.ts";
import { MutationQueue } from "./platform/node/mutation-queue.ts";
import { WorkspaceContentService } from "./services/content.ts";
import { WorkspaceDiscoveryService } from "./services/discovery.ts";
import { WorkspaceMutationService } from "./services/mutation.ts";
import { GitTrackedFilesLoader } from "./services/visibility/git-tracked-files.ts";
import { createVisibilityOperations } from "./services/visibility/incremental-operations.ts";

export interface WorkspaceNativeBridge {
	readonly rootIdentity: NativePathIdentity;
	getNativeIdentity(ref: ExistingRef | TargetRef): NativePathIdentity | undefined;
}

export interface OpenWorkspaceOptions {
	readonly cwd: string;
	readonly policy: FilesystemPolicy;
	readonly pathAccess?: FilesystemPathAccess;
	readonly context?: FsOperationContext;
	readonly onCommitted: (receipt: MutationReceipt) => void;
}

export interface WorkspaceFileSystemLease {
	readonly filesystem: WorkspaceFileSystem;
	readonly context: FsOperationContext;
	readonly nativeBridge: WorkspaceNativeBridge;
	readonly disposed: boolean;
	dispose(): void;
}

/** 共享可见性缓存和写队列，每次调用绑定独立的取消信号。 */
export class FileSystemRuntime {
	private readonly homeDirectory = homedir();
	readonly platform = process.platform;
	private readonly native = new NodeNativeFileSystem();
	private readonly git = new GitTrackedFilesLoader(this.native, path);
	private readonly mutationQueue = new MutationQueue(this.platform);
	private readonly shutdown = new AbortController();

	async open(options: OpenWorkspaceOptions): Promise<FsResult<WorkspaceFileSystemLease>> {
		const controller = new AbortController();
		const owner = this.shutdown.signal;
		const signals = [owner, controller.signal];
		if (options.context?.signal) signals.push(options.context.signal);
		const signal = AbortSignal.any(signals);
		const context: FsOperationContext = { signal };
		if (signal.aborted) return runtimeClosed(options.cwd);
		const resolved = await createWorkspaceNamespace({
			workspaceRoot: options.cwd, homeDirectory: this.homeDirectory,
			blockedPaths: options.policy.blockedPaths,
			...(options.pathAccess === undefined ? {} : { pathAccess: options.pathAccess }),
			native: this.native,
			context,
		});
		if (!resolved.ok) return resolved;
		const namespace = resolved.value;
		try {
			const visibility = await createVisibilityOperations(namespace, options.policy.visibility, this.git);
			if (signal.aborted) return runtimeClosed(options.cwd);
			const content = new WorkspaceContentService(namespace);
			return fsSuccess({
				filesystem: {
					identity: namespace.rootIdentity.canonicalPath as WorkspaceIdentity,
					root: namespace.root,
					paths: namespace,
					content,
					visibility,
					discovery: new WorkspaceDiscoveryService(namespace, visibility, content),
					mutations: new WorkspaceMutationService(namespace, this.mutationQueue, options.onCommitted),
				},
				context,
				nativeBridge: namespace,
				get disposed() { return controller.signal.aborted || owner.aborted; },
				dispose: () => controller.abort(new Error("Workspace filesystem lease is closed.")),
			});
		} catch (error) {
			return fsFailure(mapNativeError(error, namespace.root.displayPath));
		}
	}

	dispose(): void {
		if (this.shutdown.signal.aborted) return;
		this.shutdown.abort(new Error("Filesystem runtime is shut down."));
		this.git.clear();
	}
}

function runtimeClosed(path: string): FsResult<never> {
	return fsFailure({ code: "aborted", message: "Filesystem runtime is shut down.", path });
}
