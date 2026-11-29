import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import type { NativeFileSystem } from "../filesystem/contracts/native.ts";
import { findAncestorDirectory } from "../resource-paths.ts";
import path from "node:path";
import { countTextTokensSync, type TokenCounterScope } from "../token-counter.ts";
import type { SubagentCompletedResult, UnpersistedSubagentRunResult } from "./types.ts";

export interface OutputFormatOptions {
	cwd: string;
	runId: string;
	index: number;
}

export async function persistResult(result: UnpersistedSubagentRunResult, options: OutputFormatOptions, remote?: NativeFileSystem): Promise<SubagentCompletedResult> {
	const paths = remote ? path.posix : path;
	const fs = remote ?? new NodeNativeFileSystem();
	const projectDir = await findAncestorDirectory(options.cwd, ".pi", fs, paths) ?? paths.join(options.cwd, ".pi");
	const runDir = paths.join(projectDir, "subagents", "runs", options.runId);
	await fs.mkdirParents(runDir);
	const write = (file: string, text: string) => fs.atomicReplace(file, Buffer.from(text), { mode: 0o600, beforeCommit: async () => {} });
	const base = `${sanitizeFileName(result.agent)}-${options.index + 1}`;
	const completed: SubagentCompletedResult = { ...result, outputFile: paths.join(runDir, `${base}.md`) };
	await write(completed.outputFile, completed.output);
	await write(paths.join(runDir, `${base}.json`), JSON.stringify(completed, null, 2));
	return completed;
}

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

export function sanitizeFileName(name: string): string {
	return name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_").replace(/^\.+$/, "_").slice(0, 80);
}
