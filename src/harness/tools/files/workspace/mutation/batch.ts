import type { LspFileOperations, LspMutationInput } from "../../../../workspace/lsp/file-operations.ts";
import type { LspDiagnosticsSummary } from "../../../../workspace/lsp/types.ts";

interface MutationBatch {
	pending: Set<string>;
	inputs: LspMutationInput[];
	diagnostics: PromiseWithResolvers<readonly (LspDiagnosticsSummary | undefined)[]>;
}

export interface MutationBatchInvocation {
	lsp(input: LspMutationInput): Promise<LspDiagnosticsSummary | undefined>;
	settle(): void;
}

/** 收齐并行修改，按提交顺序分发批量诊断。 */
export class MutationBatchCoordinator {
	private readonly calls = new Map<string, MutationBatch>();
	private disposed = false;

	constructor(private readonly lsp: LspFileOperations) {}

	capture(ids: readonly string[]): void {
		if (this.disposed) return;
		const batch: MutationBatch = {
			pending: new Set(ids), inputs: [], diagnostics: Promise.withResolvers(),
		};
		for (const id of ids) this.calls.set(id, batch);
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
		return {
			lsp: (input) => {
				if (this.disposed) return Promise.resolve(undefined);
				const index = batch.inputs.push(input) - 1;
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
		if (batch.pending.delete(id) && batch.pending.size === 0 && batch.inputs.length > 0 && !this.disposed) {
			void this.lsp.afterMutationBatch(batch.inputs).then(batch.diagnostics.resolve, batch.diagnostics.reject);
		}
	}
}
