import { RemoteFileTools } from "../../../tools/files/workspace/remote-tools.ts";
import { remoteMcp } from "../../../tools/mcp/remote.ts";
import { remoteShell } from "../../../tools/shell/remote.ts";
import { getAgentDir } from "../../../platform/storage/agent-paths.ts";
import { LocalFileTools } from "../../../tools/files/workspace/local-tools.ts";
import { directoryInstruction } from "../../../context/system-prompt/project-context.ts";
import { isRemoteSessionCwd } from "../../../workspace/remote/session-state/cwd.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";
import { FileRoutes } from "../../../tools/files/workspace/routes.ts";
import { hostSite, type WorkspaceSite } from "../../../workspace/site.ts";
import { bindRemoteAgents } from "./subagents.ts";
import { projectToolDefaults } from "./tool-defaults.ts";
import { workspacePrompt } from "../../../context/system-prompt/service.ts";
import { bindWorkspaceTools, type HarnessWorkspace } from "../../../session/workspace.ts";
import { loadLspConfigResult } from "../../../workspace/lsp/config/loader.ts";
import { RemoteProjectSkills } from "./skills.ts";

export function createRemoteSession(workspace: RemoteWorkspace, localState: string, profilePrompt?: string) {
	const project = new RemoteProjectSkills(workspace);
	const shell = remoteShell(workspace);
	const mcpFile = `${workspace.target.authority}:${workspace.paths.join(workspace.root, ".pi", "mcp.json")}`;
	const ownsCwd = (cwd: string) => isRemoteSessionCwd(cwd, localState);
	const trustedProject = (ctx: { cwd: string; isProjectTrusted(): boolean }) => ownsCwd(ctx.cwd) && ctx.isProjectTrusted();
	const site: WorkspaceSite = { platform: workspace.platform, paths: workspace.paths, cwd: () => workspace.root, label: workspace.label,
		configProject: ctx => ownsCwd(ctx.cwd) ? workspace.configProject : undefined,
		homeDirectory: workspace.homeDirectory, temporaryDirectory: workspace.temporaryDirectory, realpathExisting: workspace.realpathExisting,
		bash: true, hasPowerShell: workspace.hasPowerShell, readEnvironment: shell.readEnvironment };
	const prompt = workspacePrompt(site, {
		project, profile: profilePrompt, accepts: ctx => ownsCwd(ctx.cwd),
		async loadInputs(prompt, ctx) {
			const trusted = ctx.isProjectTrusted();
			const agentDir = getAgentDir();
			const [system, append, personal] = await Promise.all([
				profilePrompt === undefined ? directoryInstruction(agentDir, ["SYSTEM.md"]) : undefined,
				directoryInstruction(agentDir, ["APPEND_SYSTEM.md"]), directoryInstruction(agentDir),
			]);
			const files = await workspace.promptFiles({ system: trusted && profilePrompt === undefined, append: trusted });
			if (system) prompt.customPrompt = system.content;
			prompt.appendSystemPrompt = append?.content ?? "";
			if (personal) prompt.contextFiles.push(personal);
			for (const file of files) {
				switch (workspace.paths.basename(file.path)) {
					case "SYSTEM.md": prompt.customPrompt = file.content; break;
					case "APPEND_SYSTEM.md": prompt.appendSystemPrompt = file.content; break;
					default: prompt.contextFiles.push(file);
				}
			}
		},
	});
	const userBash: HarnessWorkspace["userBash"] = (tools, ctx) => ({ exec: async (command, _cwd, options) => {
		if (!ownsCwd(ctx.cwd)) throw new Error("Session belongs to a different workspace");
		const script = await tools.resolveSkills("bash", { command }, ctx, options.signal);
		if (script.kind === "error") throw new Error(script.message);
		return shell.execBash(script.command, options.onData, options.signal);
	} });
	return {
		userBash,
		openTools(cwd) {
			if (!ownsCwd(cwd)) throw new Error("Session belongs to a different workspace");
			const host = new RemoteFileTools(workspace.worker, () => loadLspConfigResult(workspace.configProject));
			const personal = { host: new LocalFileTools(), location: hostSite };
			const files = new FileRoutes({ host, location: site }, personal, project.id);
			return bindWorkspaceTools(files, host, shell.prepare);
		},
		async closeTools() { project.clear(); },
		agentWorkspace: bindRemoteAgents(workspace, ownsCwd), prompt, project, site, gitRevision: workspace.gitRevision,
		loadDefaults: projectToolDefaults(workspace, trustedProject),
		mcp: remoteMcp(workspace.worker, mcpFile, trustedProject),
		async discoverProjectResources(cwd, resources) {
			if (!ownsCwd(cwd)) return;
			await project.discover(resources);
			await workspace.promptTemplates(file => resources.addRemoteTemplate(file, workspace.paths.basename(file.path)));
		},
	} satisfies HarnessWorkspace;
}
