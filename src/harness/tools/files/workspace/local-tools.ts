import type { LspFileOperations } from "../../../workspace/lsp/file-operations.ts";
import { findFiles } from "../find/command.ts";
import { GrepTool } from "../grep/command.ts";
import { listDirectory } from "../ls/command.ts";
import { FileToolsHost, type FileToolsHostOpenOptions } from "../runtime/host.ts";
import { isFailed } from "../shared/result.ts";
import {
	createSessionMutationScope,
	type SessionMutationScope,
} from "../runtime/session-mutation.ts";
import type { FileCall, FileOutcome } from "./calls.ts";
import { bindFileLsp } from "./mutation/lsp.ts";
import { MutationBatchCoordinator, type MutationBatchInvocation } from "./mutation/batch.ts";
import type { MutationProgressCallback } from "./mutation/progress.ts";

export interface FileMutation {
	id: string;
	onUpdate: MutationProgressCallback | undefined;
}

/** 在文件所在机器执行工具，共用当前端点的观测和搜索缓存。 */
export class LocalFileTools extends FileToolsHost {
	private readonly grep = new GrepTool();
	constructor(private readonly lsp?: LspFileOperations) { super(); }

	execute<C extends FileCall>(call: C, options: FileToolsHostOpenOptions, mutation?: FileMutation, batch?: MutationBatchInvocation): Promise<FileOutcome<C>>;
	async execute(call: FileCall, options: FileToolsHostOpenOptions, mutation?: FileMutation, batch?: MutationBatchInvocation): Promise<FileOutcome<FileCall>> {
		const opened = await this.open(options);
		if (isFailed(opened)) return opened;
		const { lsp } = this;
		try {
			switch (call[0]) {
				case "ls": return await listDirectory(call[1], opened);
				case "find": return await findFiles(call[1], opened);
				case "grep": return await this.grep.execute(call[1], { ...opened, ...(lsp && { analysis: bindFileLsp(opened, lsp) }) });
				case "read": {
					const { executeRead } = await import("./adapters/read.ts");
					return await executeRead(call[1], opened, lsp);
				}
				case "write":
				case "edit": {
					const { executeMutation } = await import("./adapters/mutation.ts");
					return await executeMutation(call, opened, lsp, mutation?.onUpdate, batch);
				}
			}
		} finally { opened.dispose(); }
	}

	override dispose() {
		this.grep.dispose();
		super.dispose();
	}
}

export class WorkspaceFileTools extends LocalFileTools {
	readonly batches: MutationBatchCoordinator;
	private readonly mutations = new Map<string, SessionMutationScope>();

	constructor(lsp: LspFileOperations) {
		super(lsp);
		this.batches = new MutationBatchCoordinator(lsp);
	}

	override async execute<C extends FileCall>(call: C, options: FileToolsHostOpenOptions, mutation?: FileMutation) {
		const batch = mutation && this.batches.invocation(mutation.id);
		try { return await super.execute(call, options, mutation, batch); }
		finally { batch?.settle(); }
	}

	async beginMutation(id: string, options: FileToolsHostOpenOptions): Promise<boolean> {
		const opened = await this.open(options);
		if (isFailed(opened)) return false;
		try {
			const scope = await createSessionMutationScope(opened, this.sessionObservations(options.sessionId));
			if (this.disposed) { scope.dispose(); return false; }
			this.mutations.set(id, scope);
			return true;
		} catch (error) {
			opened.dispose();
			throw error;
		}
	}

	async endMutation(id: string, finished: boolean) {
		const scope = this.mutations.get(id);
		if (!scope) return;
		this.mutations.delete(id);
		if (finished) await scope.finish(); else scope.dispose();
	}

	override dispose() {
		this.batches.dispose();
		for (const scope of this.mutations.values()) scope.dispose();
		this.mutations.clear();
		super.dispose();
	}
}
