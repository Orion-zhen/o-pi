import { countTextTokensSync, type TokenCounterScope } from "../token-counter/count.ts";
import type { SubagentCompletedResult } from "./types.ts";

export function formatResultForContext(result: SubagentCompletedResult, maxInlineOutputTokens: number, tokenScope: TokenCounterScope = {}): string {
	if (!exceedsTokenLimit(result.output, maxInlineOutputTokens, tokenScope)) return result.output;
	return `Subagent ${result.agent} produced too much output for inline return; full output saved to ${result.outputFile}.`;
}

export function formatFileHandoff(result: SubagentCompletedResult): string {
	return `Previous subagent ${result.agent} output exceeded the handoff limit; full output saved to ${result.outputFile}. Read that file for the complete result.`;
}

export function exceedsTokenLimit(input: string, maxTokens: number, tokenScope: TokenCounterScope = {}): boolean {
	return countTextTokensSync(input, tokenScope).tokens > maxTokens;
}
