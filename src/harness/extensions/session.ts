import { createLocalBashOperations, type BashOperations } from "../shell-tools/runtime/local-operations.ts";
import type { ToolContext } from "../runtime/session/tool-context.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hostSite, type WorkspaceSite } from "../workspace/site.ts";
import type { ProjectTemplates } from "./agents-prompts.ts";
import { projectPromptPaths } from "../prompt-resources/discovery.ts";
import { localFileRoutes } from "../file-tools/pi/workspace.ts";
import { prepareLocalShell } from "../shell-tools/local.ts";
import { localLspCommands, lspManager } from "../lsp/index.ts";
import { bindWorkspaceTools, type WorkspaceTools } from "./workspace-tools.ts";
import { sessionMcpConfig, type WorkspaceMcp } from "../workspace/mcp.ts";
import { discoverAncestorPiSkillPaths } from "../skill-context/discovery.ts";
import projectSkills from "./project-skills.ts";
import { localAgentWorkspace, type AgentWorkspace } from "../subagent/workspace.ts";
import { localPrompt, type PromptWorkspace } from "../system-prompt/service.ts";
import { userToolDefaults, type LoadToolDefaults } from "../tool-defaults/source.ts";
import { captureGitRevision } from "../telemetry/revision.ts";

type SessionContext = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

/** 会话入口绑定执行位置。SDK 的 cwd 只在项目与 SDK 共用目录时作为工作目录。 */
export interface HarnessWorkspace {
	project?: import("../skill-context/types.ts").ProjectSkillIndex | undefined;
	site: WorkspaceSite;
	prompt: PromptWorkspace;
	agentWorkspace(ctx: SessionContext): AgentWorkspace;
	userBash(shell: WorkspaceTools["shell"], ctx: ToolContext, shellPath?: string): BashOperations;
	openTools(cwd: string): WorkspaceTools;
	closeTools?(reason: "quit" | "reload"): Promise<void>;
	bind(pi: ExtensionAPI, discoverSkills?: boolean): WorkspaceTools;
	skillPaths(cwd: string, existing: Set<string>, warn: (message: string) => void): string[] | Promise<string[]>;
	loadDefaults: LoadToolDefaults;
	templates(): ProjectTemplates;
	mcp: WorkspaceMcp;
	gitRevision: typeof captureGitRevision;
}

export function localSession({ sharedLsp = false, enableSkills = true, prompt = localPrompt } = {}): HarnessWorkspace {
	const openTools = () => bindWorkspaceTools(localFileRoutes(lspManager), localLspCommands, prepareLocalShell);
	const closeTools = async (reason: string) => { if (reason === "reload" || reason === "quit" && !sharedLsp) await localLspCommands.reload(); };
	return {
		userBash: (_shell, _ctx, shellPath) => createLocalBashOperations(shellPath === undefined ? {} : { shellPath }),
		openTools, closeTools, site: hostSite, prompt, agentWorkspace: localAgentWorkspace,
		templates: () => ({ discover: projectPromptPaths }),
		skillPaths: cwd => enableSkills ? discoverAncestorPiSkillPaths(cwd) : [],
		loadDefaults: userToolDefaults, mcp: { loadConfig: sessionMcpConfig }, gitRevision: captureGitRevision,
		bind(pi, discoverSkills = true) {
			if (discoverSkills && enableSkills) projectSkills(pi);
			pi.on("session_shutdown", ({ reason }) => closeTools(reason));
			return openTools();
		},
	};
}
