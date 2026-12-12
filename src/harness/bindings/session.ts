import { createLocalBashOperations, type BashOperations } from "../shell-tools/runtime/local-operations.ts";
import type { ToolContext } from "../runtime/session/tool-context.ts";
import { hostSite, type WorkspaceSite } from "../workspace/site.ts";
import type { WorkspaceResources } from "../project-resources/catalog.ts";
import { projectPromptPaths } from "../prompt-resources/discovery.ts";
import { localFileRoutes } from "../file-tools/pi/workspace.ts";
import { prepareLocalShell } from "../shell-tools/local.ts";
import { localLspCommands, lspManager } from "../lsp/index.ts";
import { bindWorkspaceTools, type WorkspaceTools } from "./workspace-tools.ts";
import { sessionMcpConfig, type WorkspaceMcp } from "../workspace/mcp.ts";
import { discoverAncestorPiSkillPaths } from "../skill-context/discovery.ts";
import { localAgentWorkspace, type AgentWorkspace } from "../subagent/workspace.ts";
import { localPrompt, type PromptWorkspace } from "../system-prompt/service.ts";
import { userToolDefaults, type LoadToolDefaults } from "../tool-defaults/source.ts";
import { captureGitRevision } from "../telemetry/revision.ts";

type SessionContext = Pick<ToolContext, "cwd" | "isProjectTrusted">;

/** 本地会话的 cwd 是项目目录，远端会话按工作区绑定执行位置。 */
export interface HarnessWorkspace {
	project?: import("../skill-context/types.ts").ProjectSkillIndex | undefined;
	site: WorkspaceSite;
	prompt: PromptWorkspace;
	agentWorkspace(ctx: SessionContext): AgentWorkspace;
	userBash(shell: WorkspaceTools["shell"], ctx: ToolContext, shellPath?: string): BashOperations;
	openTools(cwd: string): WorkspaceTools;
	closeTools?(reason: "quit" | "reload"): Promise<void>;
	discoverProjectResources(cwd: string, resources: WorkspaceResources): void | Promise<void>;
	loadDefaults: LoadToolDefaults;
	mcp: WorkspaceMcp;
	gitRevision: typeof captureGitRevision;
}

export function localSession({ sharedLsp = false, prompt = localPrompt } = {}): HarnessWorkspace {
	const openTools = () => bindWorkspaceTools(localFileRoutes(lspManager), localLspCommands, prepareLocalShell);
	const closeTools = async (reason: string) => { if (reason === "reload" || reason === "quit" && !sharedLsp) await localLspCommands.reload(); };
	return {
		userBash: (_shell, _ctx, shellPath) => createLocalBashOperations(shellPath === undefined ? {} : { shellPath }),
		openTools, closeTools, site: hostSite, prompt, agentWorkspace: localAgentWorkspace,
		discoverProjectResources(cwd, resources) {
			for (const path of discoverAncestorPiSkillPaths(cwd)) resources.extend("skills", path, "project");
			for (const path of projectPromptPaths(cwd)) resources.extend("prompts", path, "project");
		},
		loadDefaults: userToolDefaults, mcp: { loadConfig: sessionMcpConfig }, gitRevision: captureGitRevision,
	};
}
