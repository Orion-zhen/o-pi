import { onTestFinished } from "vitest";
import type { FileCall } from "../../../src/harness/file-tools/pi/calls.ts";
import { LocalFileTools } from "../../../src/harness/file-tools/pi/local-tools.ts";
import { executeFile } from "../../helpers/file-invocation.ts";

export function workspaceTools(cwd: string) {
	const host = new LocalFileTools();
	onTestFinished(() => host.dispose());
	return <C extends FileCall>(...call: C) => executeFile(call, { host, cwd, sessionId: "filesystem" });
}
