import { createLocalBashOperations } from "../../tools/shell/runtime/local-operations.ts";
import { hostSite } from "../../workspace/site.ts";
import { projectPromptPaths } from "../../context/templates/discovery.ts";
import { localFileRoutes } from "../../tools/files/workspace/bind.ts";
import { prepareLocalShell } from "../../tools/shell/local.ts";
import { localLspCommands, lspManager } from "../../workspace/lsp/index.ts";
import { bindWorkspaceTools, type HarnessWorkspace } from "../../session/workspace.ts";
import { sessionMcpConfig } from "../../tools/mcp/workspace.ts";
import { discoverAncestorPiSkillPaths } from "../../context/skills/discovery.ts";
import { localAgentWorkspace } from "../../tools/subagent/workspace.ts";
import type { AgentInstructions } from "../../context/resources/agent-profile.ts";
import { localSessionPrompt } from "../../context/system-prompt/local.ts";
import { userToolDefaults } from "../../tools/defaults/source.ts";
import { captureGitRevision } from "../../observability/telemetry/revision.ts";

export function localSession({ sharedLsp, profile }: { sharedLsp: boolean; profile?: AgentInstructions | undefined }): HarnessWorkspace {
	const openTools = () => bindWorkspaceTools(localFileRoutes(lspManager), localLspCommands, prepareLocalShell);
	const closeTools = async (reason: string) => { if (reason === "reload" || reason === "quit" && !sharedLsp) await localLspCommands.reload(); };
	return {
		userBash: (_shell, _ctx, shellPath) => createLocalBashOperations(shellPath),
		openTools, closeTools, site: hostSite, prompt: localSessionPrompt(profile), agentWorkspace: localAgentWorkspace,
		discoverProjectResources(cwd, resources) {
			for (const path of discoverAncestorPiSkillPaths(cwd)) resources.extend("skills", path, "project");
			for (const path of projectPromptPaths(cwd)) resources.extend("prompts", path, "project");
		},
		loadDefaults: userToolDefaults, mcp: { loadConfig: sessionMcpConfig }, gitRevision: captureGitRevision,
	};
}
