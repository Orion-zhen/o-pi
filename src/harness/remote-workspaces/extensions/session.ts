import { existsSync } from "node:fs";
import { getAgentDir, SessionManager, type Args, type ExtensionAPI, type ExtensionContext, type ToolInfo } from "@earendil-works/pi-coding-agent";
import { LocalFileTools } from "../../file-tools/pi/local-tools.ts";
import { directoryInstruction } from "../../system-prompt/project-context.ts";
import { isRemoteSessionCwd } from "../session-state/cwd.ts";
import type { RemoteWorkspace } from "../workspace.ts";
import { FileRoutes } from "../../file-tools/pi/routes.ts";
import { hostSite, type WorkspaceSite } from "../../workspace/site.ts";
import { RemotePromptTemplates } from "./templates.ts";
import { bindRemoteAgents } from "./subagents.ts";
import { projectToolDefaults } from "./tool-defaults.ts";
import projectSkills from "../../extensions/project-skills.ts";
import type { HarnessWorkspace } from "../../extensions/session.ts";
import { workspacePrompt } from "../../system-prompt/service.ts";
import { bindWorkspaceTools, WORKSPACE_TOOLS } from "../../extensions/workspace-tools.ts";
import { commandSkills } from "../../skill-context/loader.ts";
import { loadLspConfigResult } from "../../lsp/config/loader.ts";
import { RemoteProjectSkills } from "./skills.ts";

// 未在目标平台启用的 Shell 也不能由宿主扩展替代。
const workspaceTools = new Set(["read", "write", "edit", "ls", "find", "grep", "bash", "powershell", "skill"]);

function canRunTool(tool: ToolInfo): boolean {
	return !workspaceTools.has(tool.name) || tool.sourceInfo.path === `<inline:${WORKSPACE_TOOLS}>`;
}

export function createRemoteSession(workspace: RemoteWorkspace, localState: string, options: Pick<Args, "systemPrompt" | "appendSystemPrompt"> & { contextFiles: boolean; skills: "off" | "explicit" | "discover" }) {
	const { skills, contextFiles: includeContext } = options;
	const project = skills === "discover" ? new RemoteProjectSkills(workspace) : undefined;
	const ownsCwd = (cwd: string) => isRemoteSessionCwd(cwd, localState);
	const trustedProject = (ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">) => ownsCwd(ctx.cwd) && ctx.isProjectTrusted();
	const agents = bindRemoteAgents(workspace, ownsCwd);
	const site: WorkspaceSite = { platform: workspace.platform, paths: workspace.paths, cwd: () => workspace.root, label: workspace.label,
		configProject: ctx => ownsCwd(ctx.cwd) ? workspace.configProject : undefined,
		homeDirectory: workspace.homeDirectory, temporaryDirectory: workspace.temporaryDirectory, realpathExisting: workspace.realpathExisting, bash: true, readEnvironment: workspace.shell.readEnvironment };
	const prompt = workspacePrompt(site, agents.agentProject, {
		project, accepts: ctx => ownsCwd(ctx.cwd),
		async loadInputs(prompt, ctx) {
			const trusted = ctx.isProjectTrusted();
			const system = trusted && options.systemPrompt === undefined;
			const append = trusted && options.appendSystemPrompt === undefined;
			if (includeContext) {
				const personal = await directoryInstruction(getAgentDir());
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
	return {
		...agents, prompt, project, site, gitRevision: workspace.gitRevision,
		loadDefaults: projectToolDefaults(workspace, trustedProject),
		mcp: workspace.mcp(trustedProject),
		templates: () => new RemotePromptTemplates(workspace, ownsCwd),
		bind: (pi: ExtensionAPI) => bindRemoteWorkspace(pi, workspace, site, ownsCwd, skills !== "off", project),
	} satisfies HarnessWorkspace & { project: RemoteProjectSkills | undefined };
}

function bindRemoteWorkspace(pi: ExtensionAPI, workspace: RemoteWorkspace, site: WorkspaceSite, ownsCwd: (cwd: string) => boolean, enableSkills: boolean, project: RemoteProjectSkills | undefined) {
	pi.registerFlag(workspace.target.protocol, { type: "string", description: `Use ${workspace.cliSyntax} (default: remote $HOME)` });
	let context: Parameters<WorkspaceSite["configProject"]>[0] | undefined;
	pi.on("session_start", (_event, ctx) => { context = ctx; });
	const host = workspace.fileTools(() => loadLspConfigResult(context && site.configProject(context)));
	const personal = enableSkills ? { host: new LocalFileTools(), location: hostSite } : undefined;
	const files = new FileRoutes({ host, location: site }, personal, project?.id);
	const tools = bindWorkspaceTools(files, host, workspace.shell.prepare, project);
	if (project) {
		projectSkills(pi, async (_cwd, ctx) => {
			if (!ownsCwd(ctx.cwd)) return [];
			const existing = new Set(commandSkills(pi.getCommands(), ctx).filter(skill => !project.isIndexFile(skill.path)).map(skill => skill.name));
			return project.discover(existing, message => ctx.ui.notify(message, "warning"));
		});
		pi.on("session_shutdown", () => project.dispose());
	}
	pi.on("session_before_switch", (event, ctx) => {
		const target = event.targetSessionFile;
		// /import 在复制前只提供尚不存在的目标；实际会话仍由 ctx.cwd 验证。
		if (event.reason !== "resume" || !target || !existsSync(target)) return;
		try {
			if (ownsCwd(SessionManager.open(target).getCwd())) return;
			ctx.ui.notify("Session belongs to another workspace. Use --fork to start a branch here.", "warning");
		} catch (error) {
			ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
		}
		return { cancel: true };
	});
	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setStatus("workspace", `${site.label}:${workspace.root}`);
	});
	// Pi 的手动命令日志留在宿主供用户打开，不把它当作可供模型 read 的远端路径。
	pi.on("context", ({ messages }) => {
		if (!messages.some(m => m.role === "bashExecution" && m.fullOutputPath)) return;
		return { messages: messages.map(m => {
			if (m.role !== "bashExecution" || !m.fullOutputPath) return m;
			const { fullOutputPath: _hostPath, ...message } = m;
			return { ...message, fullOutputError: "Full output is only available on the host" };
		}) };
	});
	pi.on("user_bash", (_event, ctx) => ({ operations: { exec: async (command, _cwd, options) => {
		if (!ownsCwd(ctx.cwd)) throw new Error("Session belongs to a different workspace");
		const script = await tools.shell.resolveSkills("bash", { command }, ctx, options.signal);
		if (script.kind === "error") throw new Error(script.message);
		try { return await workspace.shell.execBash(script.command, options.onData, options.signal); }
		finally { pi.events.emit("opi:remote-user-bash-end", undefined); }
	} } }));
	pi.on("tool_call", (event, ctx) => {
		const tool = pi.getAllTools().find(({ name }) => name === event.toolName);
		if (!ownsCwd(ctx.cwd) || !tool || !canRunTool(tool)) return { block: true, reason: "Tool is not bound to this workspace" };
	});
	return tools;
}
