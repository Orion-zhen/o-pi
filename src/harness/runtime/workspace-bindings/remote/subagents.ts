import { launchSubagent } from "../../../tools/subagent/process/launch.ts";
import type { AgentWorkspace, AgentWorkspaceContext } from "../../../tools/subagent/workspace.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";
import { remoteSessionStorageKey } from "../../../workspace/remote/session-state/directory.ts";

export function bindRemoteAgents(workspace: RemoteWorkspace) {
	return (ctx: AgentWorkspaceContext): AgentWorkspace => {
		const hostCwd = ctx.cwd;
		const trusted = ctx.isProjectTrusted();
		return {
			sessionStorageKey: () => remoteSessionStorageKey(workspace.target),
			resolveCwd: workspace.resolveAgentCwd,
			runProcess(input, options) {
				const reuseTrust = !!input.profile || !trusted || input.cwd === workspace.root;
				return launchSubagent(input, options, reuseTrust ? trusted : undefined, { workspace, hostCwd });
			},
		};
	};
}
