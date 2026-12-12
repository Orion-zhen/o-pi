import { getAgentDir } from "../../session/paths.ts";
import { LocalFileTools } from "../../file-tools/pi/local-tools.ts";
import { directoryInstruction } from "../../system-prompt/project-context.ts";
import { isRemoteSessionCwd } from "../session-state/cwd.ts";
import type { RemoteWorkspace } from "../workspace.ts";
import { FileRoutes } from "../../file-tools/pi/routes.ts";
import { hostSite, type WorkspaceSite } from "../../workspace/site.ts";
import { RemotePromptTemplates } from "./templates.ts";
import { bindRemoteAgents } from "./subagents.ts";
import { projectToolDefaults } from "./tool-defaults.ts";
import type { HarnessWorkspace } from "../../bindings/session.ts";
import { workspacePrompt } from "../../system-prompt/service.ts";
import { bindWorkspaceTools } from "../../bindings/workspace-tools.ts";
import { loadLspConfigResult } from "../../lsp/config/loader.ts";
import { RemoteProjectSkills } from "./skills.ts";

export function createRemoteSession(workspace: RemoteWorkspace, localState: string, options: { systemPrompt?: string; appendSystemPrompt?: string | string[] | undefined; profilePrompt?: string | undefined; contextFiles: boolean; skills: "off" | "explicit" | "discover" }) {
	const { skills, contextFiles: includeContext } = options;
	const project = skills === "discover" ? new RemoteProjectSkills(workspace) : undefined;
	const ownsCwd = (cwd: string) => isRemoteSessionCwd(cwd, localState);
	const trustedProject = (ctx: { cwd: string; isProjectTrusted(): boolean }) => ownsCwd(ctx.cwd) && ctx.isProjectTrusted();
	const site: WorkspaceSite = { platform: workspace.platform, paths: workspace.paths, cwd: () => workspace.root, label: workspace.label,
		configProject: ctx => ownsCwd(ctx.cwd) ? workspace.configProject : undefined,
		homeDirectory: workspace.homeDirectory, temporaryDirectory: workspace.temporaryDirectory, realpathExisting: workspace.realpathExisting, bash: true, readEnvironment: workspace.shell.readEnvironment };
	const prompt = workspacePrompt(site, {
		project, accepts: ctx => ownsCwd(ctx.cwd),
		async loadInputs(prompt, ctx) {
			const trusted = ctx.isProjectTrusted();
			if (options.appendSystemPrompt !== undefined) prompt.appendSystemPrompt = [options.appendSystemPrompt].flat().join("\n\n");
			const system = trusted && options.systemPrompt === undefined && options.profilePrompt === undefined;
			const append = trusted && options.appendSystemPrompt === undefined;
			const agentDir = getAgentDir();
			if (options.profilePrompt !== undefined) prompt.customPrompt = options.profilePrompt;
			else if (options.systemPrompt === undefined && prompt.customPrompt === undefined) {
				const personal = await directoryInstruction(agentDir, ["SYSTEM.md"]);
				if (personal) prompt.customPrompt = personal.content;
			}
			if (options.appendSystemPrompt === undefined && !prompt.appendSystemPrompt) {
				prompt.appendSystemPrompt = (await directoryInstruction(agentDir, ["APPEND_SYSTEM.md"]))?.content ?? "";
			}
			if (includeContext) {
				const personal = await directoryInstruction(agentDir);
				if (personal) prompt.contextFiles.push(personal);
			}
			if (!includeContext && !system && !append) return;
			for (const file of await workspace.promptFiles({ context: includeContext, system, append })) {
				switch (workspace.paths.basename(file.path)) {
					case "SYSTEM.md": prompt.customPrompt = file.content; break;
					case "APPEND_SYSTEM.md": prompt.appendSystemPrompt = file.content; break;
					default: prompt.contextFiles.push(file);
				}
			}
		},
	});
	const openTools = (context: () => { cwd: string } | undefined) => {
		const host = workspace.fileTools(() => { const ctx = context(); return loadLspConfigResult(ctx && site.configProject(ctx)); });
		const personal = skills !== "off" ? { host: new LocalFileTools(), location: hostSite } : undefined;
		const files = new FileRoutes({ host, location: site }, personal, project?.id);
		return bindWorkspaceTools(files, host, workspace.shell.prepare, project);
	};
	const userBash: HarnessWorkspace["userBash"] = (shell, ctx) => ({ exec: async (command, _cwd, options) => {
		if (!ownsCwd(ctx.cwd)) throw new Error("Session belongs to a different workspace");
		const script = await shell.resolveSkills("bash", { command }, ctx, options.signal);
		if (script.kind === "error") throw new Error(script.message);
		return workspace.shell.execBash(script.command, options.onData, options.signal);
	} });
	return {
		userBash, openTools(cwd: string) {
			if (!ownsCwd(cwd)) throw new Error("Session belongs to a different workspace");
			return openTools(() => ({ cwd }));
		},
		async closeTools() { await project?.dispose(); },
		agentWorkspace: bindRemoteAgents(workspace, ownsCwd), prompt, project, site, gitRevision: workspace.gitRevision,
		loadDefaults: projectToolDefaults(workspace, trustedProject),
		mcp: workspace.mcp(trustedProject),
		templates: () => new RemotePromptTemplates(workspace, ownsCwd),
		skillPaths: (cwd, names, warn) => ownsCwd(cwd) && project ? project.discover(names, warn) : [],
	} satisfies HarnessWorkspace & { project: RemoteProjectSkills | undefined };
}
