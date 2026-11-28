import type { FilesystemPathAccess } from "../../filesystem/contracts/access.ts";
import type { FsOperationContext } from "../../filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../filesystem/contracts/workspace.ts";
import {
	FileSystemRuntime,
	type WorkspaceNativeBridge,
} from "../../filesystem/runtime.ts";
import { FileToolsConfigProvider } from "../config.ts";
import { fail, isFailed, mapFsError, type ToolOutcome } from "../shared/result.ts";
import type { FileToolLimits } from "../../file-tool-limits.ts";
import { ObservationStore, type FileObservations, type ObservationEntry } from "./observation-store.ts";
import {
	createSessionMutationScope,
	type SessionMutationScope,
} from "./session-mutation.ts";

export interface FileToolsHostOpenOptions {
	readonly cwd: string;
	readonly sessionId: string;
	readonly signal?: AbortSignal;
	readonly pathAccess?: FilesystemPathAccess;
	readonly trustedRemote?: boolean;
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

/** 统一拥有配置、文件系统、调用租约和会话观测。 */
export class FileToolsHost {
	constructor(
		private readonly filesystem = new FileSystemRuntime(),
		private readonly config = new FileToolsConfigProvider(),
	) {}
	private readonly sessions = new Map<string, ObservationStore>();
	private disposed = false;

	restoreSession(sessionId: string, observations: readonly ObservationEntry[]): void {
		this.sessions.set(sessionId, new ObservationStore(observations, this.filesystem.platform));
	}

	sessionObservations(sessionId: string): readonly ObservationEntry[] {
		return this.sessions.get(sessionId)?.entries() ?? [];
	}

	async beginSessionMutation(options: FileToolsHostOpenOptions): Promise<SessionMutationScope | undefined> {
		const observation = this.sessions.get(options.sessionId);
		if (observation === undefined || observation.size === 0) return undefined;
		const opened = await this.open(options);
		if (isFailed(opened)) return undefined;
		try {
			return await createSessionMutationScope({
				filesystem: opened.filesystem,
				observation: opened.observation,
				observations: observation.entries(),
				maxFileBytes: Math.max(
					opened.limits.read_max_file_bytes,
					opened.limits.write_max_file_bytes,
					opened.limits.edit_max_file_bytes,
				),
				dispose: () => opened.dispose(),
			});
		} catch (error) {
			opened.dispose();
			throw error;
		}
	}

	async open(options: FileToolsHostOpenOptions): Promise<ToolOutcome<FileToolsInvocation>> {
		if (this.disposed) return hostClosed();
		if (isAborted(options.signal)) return operationAborted();

		const config = await this.config.load(options.cwd, options.trustedRemote);
		if (this.disposed) return hostClosed();
		if (!config.ok) return fail("CONFIG_ERROR", config.error.message, config.error.details === undefined ? {} : { details: config.error.details });
		if (isAborted(options.signal)) return operationAborted();

		let observation: FileObservations;
		const opened = await this.filesystem.open({
			cwd: options.cwd,
			policy: config.value.filesystem,
			...(options.pathAccess === undefined ? {} : { pathAccess: options.pathAccess }),
			...(options.signal === undefined ? {} : { context: { signal: options.signal } }),
			onCommitted: (receipt) => { observation.remember(receipt.target, receipt); },
		});
		if (!opened.ok) return mapFsError(opened.error);
		if (this.disposed) {
			opened.value.dispose();
			return hostClosed();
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
			limits: Object.freeze(config.value.limits),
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
		this.config.dispose();
	}
}

function hostClosed(): ReturnType<typeof fail> {
	return fail("OPERATION_ABORTED", "File-tools host is shut down.");
}

function isAborted(signal: AbortSignal | undefined): boolean {
	return signal?.aborted === true;
}

function operationAborted(): ReturnType<typeof fail> {
	return fail("OPERATION_ABORTED", "Operation aborted.");
}
