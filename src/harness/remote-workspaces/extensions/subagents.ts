import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentProject } from "../../subagent/agents.ts";
import { buildAgentLaunch } from "../../subagent/launch.ts";
import { runAgentProcess } from "../../subagent/process.ts";
import type { AgentWorkspace } from "../../subagent/workspace.ts";
import type { RemoteWorkspace } from "../workspace.ts";
import { remoteCliArgs } from "../connections/target.ts";

type Session = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

export function bindRemoteAgents(workspace: RemoteWorkspace, ownsCwd: (cwd: string) => boolean) {
	const project: AgentProject = { projectAgents: workspace.projectAgents, configProject: workspace.configProject };
	return {
		agentProject: (ctx: Session) => ownsCwd(ctx.cwd) ? project : {},
		agentWorkspace(ctx: Session): AgentWorkspace {
			if (!ownsCwd(ctx.cwd)) throw new Error("Session belongs to a different workspace");
			const trusted = ctx.isProjectTrusted();
			return {
				...project,
				root: workspace.root,
				resolveCwd: workspace.resolveAgentCwd,
				writeAgentResult: workspace.writeAgentResult,
				runProcess: remoteAgentProcess(workspace, ctx.cwd, trusted),
			};
		},
	};
}

function remoteAgentProcess(workspace: RemoteWorkspace, hostCwd: string, trusted: boolean): AgentWorkspace["runProcess"] {
	return async (input, options = {}) => {
		async function run(agentFile?: string) {
			const launch = await buildAgentLaunch(input, agentFile);
			launch.args.unshift(...remoteCliArgs(workspace.target, launch.cwd), trusted ? "--approve" : "--no-approve");
			return runAgentProcess(input.timeoutMs, { ...launch, cwd: hostCwd }, options, workspace.agentEnvironment);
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
