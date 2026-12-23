import { createRemoteSession } from "../../../../src/harness/runtime/workspace-bindings/remote/session.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import type { RemoteWorkspace } from "../../../../src/harness/workspace/remote/workspace.ts";
import type { CapturedResult } from "../../../helpers/tools.ts";
import { workspaceTools } from "../../../helpers/workspace-tools.ts";
import { executeTool } from "../../tools/files/fixture.ts";

export function remoteTools(workspace: RemoteWorkspace, cwd: string) {
	const ctx = {
		cwd, sessionManager: SessionManager.create(cwd, cwd), isProjectTrusted: () => false,
		model: undefined, thinkingLevel: "off", signal: undefined,
	};
	const tools = workspaceTools(createRemoteSession(workspace), cwd, ctx.sessionManager);
	return {
		ctx, tools,
		run: (name: string, input: unknown, signal?: AbortSignal, update?: (result: CapturedResult) => void, id?: string) =>
			executeTool(tools.registered, name, input, ctx, signal, update, id),
		bash: (command: string, onData: (data: Buffer) => void, signal?: AbortSignal) => tools.bash(command, { ...ctx, signal }, onData),
		[Symbol.asyncDispose]: () => tools.close(ctx),
	};
}
