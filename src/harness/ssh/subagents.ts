import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentProject } from "../subagent/agents.ts";
import { buildAgentLaunch } from "../subagent/launch.ts";
import { runAgentProcess } from "../subagent/process.ts";
import type { AgentWorkspace } from "../subagent/workspace.ts";
import { isSshSessionCwd } from "./session-cwd.ts";
import type { SshWorkspace } from "./workspace.ts";

type Session = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

export function sshAgentProject(workspace: SshWorkspace, trusted: boolean): AgentProject {
	return trusted ? { projectAgents: workspace.projectAgents } : {};
}

export function bindSshAgents(workspace: SshWorkspace, localState: string) {
	return {
		agentProject: (ctx: Session) => sshAgentProject(workspace, isSshSessionCwd(ctx.cwd, localState) && ctx.isProjectTrusted()),
		agentWorkspace(ctx: Session): AgentWorkspace {
			if (!isSshSessionCwd(ctx.cwd, localState)) throw new Error("Session belongs to a different workspace");
			const trusted = ctx.isProjectTrusted();
			return {
				...sshAgentProject(workspace, trusted),
				root: workspace.root,
				resolveCwd: workspace.resolveAgentCwd,
				writeAgentResult: workspace.writeAgentResult,
				runProcess: sshAgentProcess(workspace.host, ctx.cwd, trusted),
			};
		},
	};
}

function sshAgentProcess(host: string, hostCwd: string, trusted: boolean): AgentWorkspace["runProcess"] {
	return async (input, options = {}) => {
		async function run(agentFile?: string) {
			const launch = await buildAgentLaunch(input, agentFile);
			launch.args.unshift("--ssh", `${host}:${launch.cwd}`, trusted ? "--approve" : "--no-approve");
			return runAgentProcess(input.timeoutMs, { ...launch, cwd: hostCwd }, options, ["SSH_AUTH_SOCK", "USER", "USERNAME", "PROGRAMDATA"]);
		}
		if (input.execution.contextMode === "fork" || input.agent.source === "user") return run();
		// SDK 从宿主读取系统提示词，远端项目子代理的定义需要临时文件。
		const temp = await mkdtemp(path.join(tmpdir(), "opi-agent-"));
		try {
			const file = path.join(temp, "agent.md");
			await writeFile(file, `---\n---\n${input.agent.body}`, { mode: 0o600 });
			return await run(file);
		} finally {
			await rm(temp, { recursive: true, force: true });
		}
	};
}
