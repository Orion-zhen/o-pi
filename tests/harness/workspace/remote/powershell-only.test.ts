import { expect, it } from "vitest";
import { sshTarget } from "../../../helpers/sshd.ts";
import { openRemoteWorkspace } from "../../../../src/harness/workspace/remote/workspace.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";
import { remoteTools } from "./tools.ts";

const target = process.env.OPI_TEST_POWERSHELL_ONLY_SSH_TARGET;
const temp = useTempDir("opi-ssh-powershell-");
useTestConfigs();
it.runIf(target)("只有 PowerShell 的 Windows 工作区可运行模型工具，手动命令仍要求 Bash", async () => {
	if (!target) throw new Error("Missing Windows SSH target");
	const ws = await openRemoteWorkspace(sshTarget(target));
	try {
		expect(ws.platform).toBe("win32");
		await using session = remoteTools(ws, temp.path);
		const { ctx, tools } = session;
		const input = { command: "Write-Output $env:PI_SESSION_ID" };
		expect(await tools.approve({ type: "tool_call", toolName: "powershell", toolCallId: "powershell-1", input }, ctx)).toBeUndefined();
		const result = await session.run("powershell", input);
		expect(result.structuredContent).toMatchObject({ exit_code: 0, output: expect.stringContaining(ctx.sessionManager.getSessionId()) });
		await expect(session.bash("pwd", () => {})).rejects.toThrow(/bash/i);
		expect(await session.run("powershell", { command: "Write-Output (Get-Location).Path" }))
			.toMatchObject({ structuredContent: { exit_code: 0, output: expect.stringContaining(ws.root) } });
	} finally { await ws.dispose(); }
}, 30000);
