import { onTestFinished } from "vitest";
import type { FileCall } from "../../../../src/harness/tools/files/workspace/calls.ts";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import { executeFile } from "../../../helpers/file-invocation.ts";

export function workspaceTools(cwd: string) {
	const host = new LocalFileTools();
	onTestFinished(() => host.dispose());
	return <C extends FileCall>(...call: C) => executeFile(call, { host, cwd, sessionId: "filesystem" });
}
