import { openTestFiles } from "./file-config.ts";
import { findFiles } from "../../src/harness/file-tools/find/command.ts";
import type { FindParams, FindDetails } from "../../src/harness/file-tools/find/types.ts";
import { FileToolsHost } from "../../src/harness/file-tools/runtime/host.ts";
import { isFailed, type ToolOutcome } from "../../src/harness/file-tools/shared/result.ts";

export async function findWorkspaceFiles(
	cwd: string,
	params: FindParams,
	signal?: AbortSignal,
): Promise<ToolOutcome<FindDetails>> {
	const host = new FileToolsHost();
	try {
		const opened = await openTestFiles(host, { cwd, sessionId: "find-test", ...(signal === undefined ? {} : { signal }) });
		if (isFailed(opened)) return opened;
		try {
			return await findFiles(params, opened);
		} finally {
			opened.dispose();
		}
	} finally {
		host.dispose();
	}
}
