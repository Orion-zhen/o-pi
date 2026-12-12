import type { WorkspaceResources } from "../context/resources/catalog.ts";
import type { ProjectSkillIndex } from "../context/skills/types.ts";
import type { PromptWorkspace } from "../context/system-prompt/service.ts";
import type { captureGitRevision } from "../observability/telemetry/revision.ts";
import type { LoadToolDefaults } from "../tools/defaults/source.ts";
import type { WorkspaceMcp } from "../tools/mcp/workspace.ts";
import type { BashOperations } from "../tools/shell/runtime/local-operations.ts";
import type { AgentWorkspace, AgentWorkspaceContext } from "../tools/subagent/workspace.ts";
import type { WorkspaceSite } from "../workspace/site.ts";
import type { ToolContext } from "./tools/context.ts";
import type { FileRoutes } from "../tools/files/workspace/routes.ts";
import type { ShellSkillSite } from "../tools/shell/skill-resource.ts";
import { createShellCalls, type ShellWorkspace } from "../tools/shell/prepare.ts";
import { bindFileWorkspace, type FileWorkspace } from "../tools/files/workspace/bind.ts";
import type { LspCommands } from "../workspace/lsp/commands.ts";
import type { ApprovalWorkspace } from "../tools/approval/session.ts";

export interface WorkspaceTools extends ApprovalWorkspace {
	files: FileWorkspace;
	lsp: LspCommands;
}

/** 本地会话的 cwd 是项目目录，远端会话按工作区绑定执行位置。 */
export interface HarnessWorkspace {
	project?: ProjectSkillIndex | undefined;
	site: WorkspaceSite;
	prompt: PromptWorkspace;
	agentWorkspace(ctx: AgentWorkspaceContext): AgentWorkspace;
	userBash(shell: WorkspaceTools["shell"], ctx: ToolContext, shellPath?: string): BashOperations;
	openTools(cwd: string): WorkspaceTools;
	closeTools?(reason: "quit" | "reload"): Promise<void>;
	discoverProjectResources(cwd: string, resources: WorkspaceResources): void | Promise<void>;
	loadDefaults: LoadToolDefaults;
	mcp: WorkspaceMcp;
	gitRevision: typeof captureGitRevision;
}

export function bindWorkspaceTools(routes: FileRoutes, lsp: LspCommands, prepare: ShellWorkspace["prepare"]): WorkspaceTools {
	const site = routes.workspace.location;
	const skills: ShellSkillSite = {
		paths: site.paths, realpathExisting: site.realpathExisting,
		denial(source, trusted) {
			const owner = routes.skillSite(source, trusted);
			if (owner === routes.workspace) return;
			return owner ? "Shell cannot access skills on another filesystem. Use file tools instead." : "Skill is not authorized in this workspace.";
		},
	};
	return { site, shell: createShellCalls({ ...site, prepare, skills }), files: bindFileWorkspace(routes), lsp };
}
