import { LocalFileTools } from "../../src/harness/tools/files/workspace/local-tools.ts";
import type { GrepParams } from "../../src/harness/tools/files/grep/types.ts";
import type { LspFileOperations } from "../../src/harness/workspace/lsp/file-operations.ts";
import { executeFile } from "./file-invocation.ts";
import { lspOperations } from "./lsp.ts";

let host = new LocalFileTools();

export async function grepWorkspaceFiles(cwd: string, params: GrepParams, signal?: AbortSignal, runtime?: { lsp: Partial<LspFileOperations> }) {
	const endpoint = runtime ? new LocalFileTools(lspOperations(runtime.lsp)) : host;
	try {
		return await executeFile(["grep", params], { host: endpoint, cwd, sessionId: "grep-test", ...(signal && { signal }) });
	} finally {
		if (runtime) endpoint.dispose();
	}
}

export function clearGrepTestRuntime(): void {
	host.dispose();
	host = new LocalFileTools();
}
