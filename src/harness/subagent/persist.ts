import path from "node:path";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { findAncestorDirectory } from "../project-resources/paths.ts";
import type { UnpersistedSubagentRunResult } from "./types.ts";

function sanitizeFileName(name: string): string {
	return name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_").replace(/^\.+$/, "_").slice(0, 80);
}

export async function writeAgentResult(result: UnpersistedSubagentRunResult, index: number, signal?: AbortSignal): Promise<string> {
	const fs = new NodeNativeFileSystem();
	const dir = await findAncestorDirectory(result.cwd, ".pi") ?? path.join(result.cwd, ".pi");
	const runDir = path.join(dir, "subagents", "runs", result.runId);
	const options = { mode: 0o600, beforeCommit: async () => {}, ...(signal && { signal }) };
	await fs.mkdirParents(runDir, signal && { signal });
	const base = path.join(runDir, `${sanitizeFileName(result.agent)}-${index + 1}`);
	const outputFile = `${base}.md`;
	await fs.atomicReplace(outputFile, Buffer.from(result.output), options);
	await fs.atomicReplace(`${base}.json`, Buffer.from(JSON.stringify({ ...result, outputFile }, null, 2)), options);
	return outputFile;
}
