import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { buildAgentLaunch } from "../../subagent/launch.ts";
import { runAgentProcess } from "../../subagent/process.ts";
import type { AgentWorkspace } from "../../subagent/workspace.ts";
import type { RemoteWorkspace } from "../workspace.ts";
import { remoteSessionStorageKey } from "../session-state/directory.ts";
import { remoteCliArgs } from "../connections/target.ts";

export function bindRemoteAgents(workspace: RemoteWorkspace, ownsCwd: (cwd: string) => boolean) {
	return (ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">): AgentWorkspace => {
		const hostCwd = ctx.cwd;
		if (!ownsCwd(hostCwd)) throw new Error("Session belongs to a different workspace");
		const trusted = ctx.isProjectTrusted();
		return {
			sessionStorageKey: () => remoteSessionStorageKey(workspace.target),
			resolveCwd: workspace.resolveAgentCwd,
			runProcess(input, options) {
				const launch = buildAgentLaunch(input);
				if (input.agent || !trusted || input.cwd === workspace.root) launch.args.unshift(trusted ? "--approve" : "--no-approve");
				launch.args.unshift(...remoteCliArgs(workspace.target, launch.cwd));
				return runAgentProcess(input.timeoutMs, { ...launch, cwd: hostCwd }, options, workspace.agentEnvironment);
			},
		};
	};
}
