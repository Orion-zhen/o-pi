import type { LspManager } from "./manager/manager.ts";
import type { MutationLineRange } from "../file-tools/shared/mutation-diagnostics.ts";
import type { LspMutationBaseline } from "./types.ts";

export interface LspDocumentAnalysisInput {
	readonly workspaceRoot: string;
	readonly filePath: string;
	readonly content: string;
	readonly signal?: AbortSignal;
}

export interface LspMutationInput {
	readonly workspaceRoot: string;
	readonly filePath: string;
	readonly content: string;
	readonly created: boolean;
	readonly changedRanges?: readonly MutationLineRange[];
	readonly baseline?: LspMutationBaseline;
}

/** 批内首个错误不能提前释放 reload 屏障。等所有任务结束后再传播错误。 */
export async function finishBatch<T>(tasks: readonly Promise<T>[]): Promise<T[]> {
	const results = await Promise.allSettled(tasks);
	return results.map(result => {
		if (result.status === "rejected") throw result.reason;
		return result.value;
	});
}

/** 管理器直接提供文件增强，不另建转发对象。 */
export type LspFileOperations = Pick<LspManager,
	"documentAnalysis" | "prepareCodeAnalysis" | "codeAnalysis" | "beforeMutation" | "afterMutation" | "afterMutationBatch">;
