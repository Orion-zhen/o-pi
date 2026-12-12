import type { UserBashEventResult } from "@earendil-works/pi-coding-agent";
import { SessionManager } from "../../../src/harness/session/manager.ts";
import { expect, it } from "vitest";
import { createRemoteSession } from "../../../src/harness/remote-workspaces/extensions/session.ts";
import { registerWorkspaceTools } from "../../../src/harness/extensions/workspace-tools.ts";
import { parseSshTarget } from "../../../src/harness/remote-workspaces/connections/ssh/address.ts";
import { openRemoteWorkspace } from "../../../src/harness/remote-workspaces/workspace.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { executeTool } from "../file-tools/extension-fixture.ts";

const target = process.env.OPI_TEST_POWERSHELL_ONLY_SSH_TARGET;
const temp = useTempDir("opi-ssh-powershell-");
it.runIf(target)("只有 PowerShell 的 Windows 工作区可运行模型工具，手动命令仍要求 Bash", async () => {
	if (!target) throw new Error("Missing Windows SSH target");
	const ws = await openRemoteWorkspace(parseSshTarget(target));
	try {
		expect(ws.platform).toBe("win32");
		const session = createRemoteSession(ws, temp.path, { skills: "off", contextFiles: false });
		const { registered, handlers } = registerExtension(pi => registerWorkspaceTools(pi, session.bind(pi)), {
			registerFlag() {}, getAllTools: () => [{ name: "powershell", sourceInfo: { path: "<inline:tools-runtime>" } }],
		});
		const ctx = { cwd: temp.path, sessionManager: SessionManager.inMemory(temp.path), isProjectTrusted: () => false };
		const input = { command: "Write-Output $env:PI_SESSION_ID" };
		expect(await handlers.get("tool_call")?.({ type: "tool_call", toolName: "powershell", toolCallId: "ps", input }, ctx)).toBeUndefined();
		const result = await executeTool(registered, "powershell", input, ctx);
		expect(result.structuredContent).toMatchObject({ exit_code: 0, output: expect.stringContaining(ctx.sessionManager.getSessionId()) });
		const manual = await handlers.get("user_bash")?.(input, ctx) as UserBashEventResult;
		if (!manual.operations) throw new Error("Missing remote Bash operations");
		await expect(manual.operations.exec(input.command, temp.path, { onData() {} })).rejects.toThrow(/bash/i);
		expect(await executeTool(registered, "powershell", { command: "Write-Output (Get-Location).Path" }, ctx))
			.toMatchObject({ structuredContent: { exit_code: 0, output: expect.stringContaining(ws.root) } });
	} finally { await ws.dispose(); }
}, 30000);
