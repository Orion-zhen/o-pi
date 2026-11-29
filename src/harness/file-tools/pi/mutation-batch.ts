import type { LspFileOperations, LspMutationInput } from "../../lsp/file-operations.ts";
import type { LspDiagnosticsSummary } from "../../lsp/types.ts";

interface MutationBatch {
	pending: Set<string>;
	awaitingStart: number;
	files: Map<string, { index: number; input: LspMutationInput }>;
	diagnostics: PromiseWithResolvers<readonly (LspDiagnosticsSummary | undefined)[]>;
}

export interface MutationBatchInvocation {
	lsp(input: LspMutationInput): Promise<LspDiagnosticsSummary | undefined>;
	settle(): void;
}

/** 同批修改同一个文件时，使用最后提交的内容，让各次调用共享诊断结果。 */
export class MutationBatchCoordinator {
	private readonly calls = new Map<string, MutationBatch>();
	private disposed = false;

	constructor(private readonly lsp: LspFileOperations) {}

	capture(ids: readonly string[]): void {
		if (this.disposed) return;
		const batch: MutationBatch = {
			pending: new Set(ids), awaitingStart: ids.length, files: new Map(), diagnostics: Promise.withResolvers(),
		};
		for (const id of ids) this.calls.set(id, batch);
	}

	started(id: string): void {
		const batch = this.calls.get(id);
		if (batch) batch.awaitingStart--;
	}

	ended(id: string): void {
		const batch = this.calls.get(id);
		if (batch) {
			this.calls.delete(id);
			this.settle(batch, id);
		}
	}

	invocation(id: string): MutationBatchInvocation | undefined {
		const batch = this.calls.get(id);
		if (!batch) return;
		// 并行执行会在首个 execute 前发出全部启动事件。顺序执行直接使用单文件诊断。
		if (batch.awaitingStart > 0) {
			for (const pendingId of batch.pending) this.calls.delete(pendingId);
			return;
		}
		return {
			lsp: (input) => {
				if (this.disposed) return Promise.resolve(undefined);
				const key = `${input.workspaceRoot}\0${input.filePath}`;
				const index = batch.files.get(key)?.index ?? batch.files.size;
				batch.files.set(key, { input, index });
				this.settle(batch, id);
				return batch.diagnostics.promise.then(results => results[index]);
			},
			settle: () => this.settle(batch, id),
		};
	}

	dispose(): void {
		this.disposed = true;
		for (const batch of new Set(this.calls.values())) batch.diagnostics.resolve([]);
		this.calls.clear();
	}

	private settle(batch: MutationBatch, id: string) {
		if (batch.pending.delete(id) && batch.pending.size === 0 && batch.files.size > 0 && !this.disposed) {
			const inputs = [...batch.files.values()].map(file => file.input);
			void this.lsp.afterMutationBatch(inputs).then(batch.diagnostics.resolve, batch.diagnostics.reject);
		}
	}
}
