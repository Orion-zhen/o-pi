import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hostSite, type WorkspaceSite } from "../workspace/site.ts";
import type { ProjectTemplates } from "./agents-prompts.ts";
import { projectPromptPaths } from "../prompt-resources/discovery.ts";
import { localFileRoutes } from "../file-tools/pi/workspace.ts";
import { prepareLocalShell } from "../shell-tools/local.ts";
import { localLspCommands, lspManager } from "../lsp/index.ts";
import { bindWorkspaceTools, type WorkspaceTools } from "./workspace-tools.ts";
import { sessionMcpConfig, type WorkspaceMcp } from "../workspace/mcp.ts";
import projectSkills from "./project-skills.ts";
import { localAgentWorkspace, type AgentWorkspace } from "../subagent/workspace.ts";
import { localAgentProject, type AgentProject } from "../subagent/agents.ts";
import { localPrompt, type PromptWorkspace } from "../system-prompt/service.ts";
import { userToolDefaults, type LoadToolDefaults } from "../tool-defaults/source.ts";
import { captureGitRevision } from "../telemetry/revision.ts";

type SessionContext = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

/** 会话入口绑定执行位置。SDK 的 cwd 只在项目与 SDK 共用目录时作为工作目录。 */
export interface HarnessWorkspace {
	site: WorkspaceSite;
	prompt: PromptWorkspace;
	agentProject(ctx: SessionContext): AgentProject;
	agentWorkspace(ctx: SessionContext): AgentWorkspace;
	bind(pi: ExtensionAPI): WorkspaceTools;
	loadDefaults: LoadToolDefaults;
	templates(): ProjectTemplates;
	mcp: WorkspaceMcp;
	gitRevision: typeof captureGitRevision;
}

export function localSession({ sharedLsp = false, enableSkills = true } = {}): HarnessWorkspace {
	return {
		site: hostSite, prompt: localPrompt, agentProject: localAgentProject, agentWorkspace: localAgentWorkspace,
		templates: () => ({ discover: projectPromptPaths }),
		loadDefaults: userToolDefaults, mcp: { loadConfig: sessionMcpConfig }, gitRevision: captureGitRevision,
		bind(pi) {
			if (enableSkills) projectSkills(pi);
			pi.on("session_shutdown", async ({ reason }) => {
				if (reason === "reload" || reason === "quit" && !sharedLsp) await localLspCommands.reload();
			});
			return bindWorkspaceTools(localFileRoutes(lspManager), localLspCommands, prepareLocalShell);
		},
	};
}
