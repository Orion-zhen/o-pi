import { join } from "node:path";
import { hostSite } from "../../../workspace/site.ts";
import type { FilesystemPathAccess } from "../../../workspace/filesystem/contracts/access.ts";
import type { FsOperationContext } from "../../../workspace/filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../../workspace/filesystem/contracts/workspace.ts";
import {
	FileSystemRuntime,
	type WorkspaceNativeBridge,
} from "../../../workspace/filesystem/runtime.ts";
import type { FileToolsConfig } from "../config.ts";
import { fileToolsClosed, mapFsError, operationAborted, type ToolOutcome } from "../shared/result.ts";
import type { FileToolLimits } from "../limits.ts";
import { ObservationStore, type FileObservations, type ObservationEntry } from "./observation-store.ts";

export interface FileToolsHostOpenOptions {
	readonly cwd: string;
	readonly signal?: AbortSignal;
	readonly pathAccess?: FilesystemPathAccess;
	readonly config: FileToolsConfig;
}

export interface FileToolsInvocation {
	readonly filesystem: WorkspaceFileSystem;
	readonly limits: Readonly<FileToolLimits>;
	readonly observation: FileObservations;
	readonly operation: FsOperationContext;
	/** 供 LSP adapter 使用的组合边界。 */
	readonly nativeBridge: WorkspaceNativeBridge;
	dispose(): void;
}

/** 每个端点只服务一个会话，共享文件系统和版本观测，按调用分配租约。 */
export class FileToolsHost {
	private readonly filesystem = new FileSystemRuntime();
	private readonly observations = new ObservationStore(this.filesystem.platform);
	protected disposed = false;

	restoreSession(observations: readonly ObservationEntry[]): void {
		this.observations.restore(observations);
	}

	sessionObservations(): readonly ObservationEntry[] {
		return this.observations.entries();
	}

	mayTrackMutation(): boolean {
		return this.observations.size > 0;
	}

	async open(options: FileToolsHostOpenOptions): Promise<ToolOutcome<FileToolsInvocation>> {
		if (this.disposed) return fileToolsClosed();
		if (options.signal?.aborted) return operationAborted();

		let observation: FileObservations;
		const { filesystem } = options.config;
		const opened = await this.filesystem.open({
			cwd: options.cwd,
			policy: { ...filesystem, blockedPaths: [...filesystem.blockedPaths, join(hostSite.agentDirectory, "auth.json")] },
			...(options.pathAccess === undefined ? {} : { pathAccess: options.pathAccess }),
			...(options.signal === undefined ? {} : { context: { signal: options.signal } }),
			onCommitted: (receipt) => { observation.remember(receipt.target, receipt); },
		});
		if (!opened.ok) return mapFsError(opened.error);
		if (this.disposed) {
			opened.value.dispose();
			return fileToolsClosed();
		}
		const lease = opened.value;
		observation = this.observations.bind(lease);
		return {
			filesystem: lease.filesystem,
			operation: lease.context,
			nativeBridge: lease.nativeBridge,
			limits: Object.freeze(options.config.limits),
			observation,
			dispose: () => lease.dispose(),
		};
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.observations.dispose();
		this.filesystem.dispose();
	}
}
