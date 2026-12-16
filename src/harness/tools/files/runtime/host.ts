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
	readonly sessionId: string;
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

/** 管理文件系统、调用租约和会话观测。 */
export class FileToolsHost {
	private readonly filesystem = new FileSystemRuntime();
	private readonly sessions = new Map<string, ObservationStore>();
	protected disposed = false;

	restoreSession(sessionId: string, observations: readonly ObservationEntry[]): void {
		this.sessions.set(sessionId, new ObservationStore(observations, this.filesystem.platform));
	}

	sessionObservations(sessionId: string): readonly ObservationEntry[] {
		return this.sessions.get(sessionId)?.entries() ?? [];
	}

	mayTrackMutation(sessionId: string): boolean {
		return !!this.sessions.get(sessionId)?.size;
	}

	async open(options: FileToolsHostOpenOptions): Promise<ToolOutcome<FileToolsInvocation>> {
		if (this.disposed) return fileToolsClosed();
		if (options.signal?.aborted) return operationAborted();

		let observation: FileObservations;
		const opened = await this.filesystem.open({
			cwd: options.cwd,
			policy: options.config.filesystem,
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
		let store = this.sessions.get(options.sessionId);
		if (store === undefined) {
			store = new ObservationStore([], this.filesystem.platform);
			this.sessions.set(options.sessionId, store);
		}
		observation = store.bind(lease);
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
		for (const observation of this.sessions.values()) observation.dispose();
		this.sessions.clear();
		this.filesystem.dispose();
	}
}
