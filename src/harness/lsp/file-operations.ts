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

/** 管理器直接提供文件增强，不另建转发对象。 */
export type LspFileOperations = Pick<LspManager,
	"documentAnalysis" | "prepareCodeAnalysis" | "codeAnalysis" | "beforeMutation" | "afterMutation" | "afterMutationBatch">;
