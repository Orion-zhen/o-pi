import { RemoteFileTools } from "../../../tools/files/workspace/remote-tools.ts";
import { remoteMcp } from "../../../tools/mcp/remote.ts";
import { remoteShell } from "../../../tools/shell/remote.ts";
import { getAgentDir } from "../../../platform/storage/agent-paths.ts";
import { LocalFileTools } from "../../../tools/files/workspace/local-tools.ts";
import { directoryInstruction } from "../../../context/system-prompt/project-context.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";
import { FileRoutes } from "../../../tools/files/workspace/routes.ts";
import { hostSite, type WorkspaceSite } from "../../../workspace/site.ts";
import { bindRemoteAgents } from "./subagents.ts";
import { projectToolDefaults } from "./tool-defaults.ts";
import type { AgentInstructions } from "../../../context/resources/agent-profile.ts";
import { workspacePrompt } from "../../../context/system-prompt/service.ts";
import { bindWorkspaceTools, type HarnessWorkspace } from "../../../session/workspace.ts";
import { loadLspConfigResult } from "../../../workspace/lsp/config/loader.ts";
import { RemoteProjectSkills } from "./skills.ts";

export function createRemoteSession(workspace: RemoteWorkspace, profile?: AgentInstructions) {
	const project = new RemoteProjectSkills(workspace);
	const shell = remoteShell(workspace);
	const mcpFile = `${workspace.target.authority}:${workspace.paths.join(workspace.root, ".pi", "mcp.json")}`;
	const site: WorkspaceSite = { platform: workspace.platform, paths: workspace.paths, cwd: () => workspace.root, label: workspace.label,
		configProject: () => workspace.configProject,
		homeDirectory: workspace.homeDirectory, temporaryDirectory: workspace.temporaryDirectory, realpathExisting: workspace.realpathExisting,
		bash: true, hasPowerShell: workspace.hasPowerShell, readEnvironment: shell.readEnvironment };
	const prompt = workspacePrompt(site, {
		project, profile,
		async loadInputs(ctx, includeSystem) {
			const agentDir = getAgentDir();
			const [system, append, personal] = await Promise.all([
				includeSystem ? directoryInstruction(agentDir, ["SYSTEM.md"]) : undefined,
				includeSystem ? directoryInstruction(agentDir, ["APPEND_SYSTEM.md"]) : undefined,
				directoryInstruction(agentDir),
			]);
			const files = await workspace.promptFiles(includeSystem && ctx.isProjectTrusted());
			const inputs = { system: system?.content, append: append?.content, files: personal ? [personal] : [] };
			for (const file of files) {
				switch (workspace.paths.basename(file.path)) {
					case "SYSTEM.md": inputs.system = file.content; break;
					case "APPEND_SYSTEM.md": inputs.append = file.content; break;
					default: inputs.files.push(file);
				}
			}
			return inputs;
		},
	});
	const userBash: HarnessWorkspace["userBash"] = (tools, ctx) => ({ exec: async (command, _cwd, options) => {
		const script = await tools.resolveSkills("bash", { command }, ctx, options.signal);
		if (script.kind === "error") throw new Error(script.message);
		return shell.execBash(script.command, options.onData, options.signal);
	} });
	return {
		userBash,
		openTools() {
			const host = new RemoteFileTools(workspace.worker, () => loadLspConfigResult(workspace.configProject));
			const personal = { host: new LocalFileTools(), location: hostSite };
			const files = new FileRoutes({ host, location: site }, personal, project.id);
			return bindWorkspaceTools(files, host, shell.prepare);
		},
		async closeTools() { project.clear(); },
		agentWorkspace: bindRemoteAgents(workspace), prompt, project, site, gitRevision: workspace.gitRevision,
		loadDefaults: projectToolDefaults(workspace),
		mcp: remoteMcp(workspace.worker, mcpFile),
		async discoverProjectResources(_cwd, resources) {
			await project.discover(resources);
			await workspace.promptTemplates(file => resources.addRemoteTemplate(file, workspace.paths.basename(file.path)));
		},
	} satisfies HarnessWorkspace;
}
