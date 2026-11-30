import { existsSync } from "node:fs";
import { getAgentDir, SessionManager, type ExtensionAPI, type ToolInfo } from "@earendil-works/pi-coding-agent";
import { bindFileWorkspace } from "../file-tools/pi/workspace.ts";
import { LocalFileTools } from "../file-tools/pi/local-tools.ts";
import { resolveShellSkillPaths } from "../shell-runtime/skill-paths.ts";
import { directoryInstruction, formatProjectContext } from "../system-prompt/project-context.ts";
import { isSshSessionCwd, isTrustedSshProject } from "../ssh/session-cwd.ts";
import { SSH_TARGET_SYNTAX } from "../ssh/target.ts";
import type { SshWorkspace } from "../ssh/workspace.ts";
import { SshFileRoutes } from "../ssh/file-routes.ts";
import { SshPromptTemplates } from "../prompt-resources/ssh-templates.ts";
import { bindSshAgents, sshAgentProject } from "../ssh/subagents.ts";
import { createShellCalls } from "../shell-runtime/prepare.ts";
import { prepareRuntimePrompt, type PromptWorkspace } from "../system-prompt/service.ts";
import { WORKSPACE_TOOLS } from "./workspace-tools.ts";
import { collectModelInvocableSkillIndex } from "../skill-context/loader.ts";
import { RemoteProjectSkills } from "../skill-context/remote-project.ts";

const workspaceTools = new Set(["read", "ls", "find", "grep", "write", "edit", "bash", "powershell", "skill"]);

function canRunTool(tool: ToolInfo): boolean {
	// 同名扩展优先级可能高于工作区，不让它替换文件工具、Shell 或技能加载器。
	return !workspaceTools.has(tool.name) || tool.sourceInfo.path === `<inline:${WORKSPACE_TOOLS}>`;
}

export function createSshSession(workspace: SshWorkspace, localState: string, options: { contextFiles: boolean; skills: "off" | "explicit" | "discover" }) {
	const { skills, contextFiles: includeContext } = options;
	const project = skills === "discover" ? new RemoteProjectSkills(workspace) : undefined;
	const agents = bindSshAgents(workspace, localState);
	const prompt: PromptWorkspace = {
		root: workspace.root,
		async prepare(options, ctx) {
			if (!isSshSessionCwd(ctx.cwd, localState)) return;
			const trusted = ctx.isProjectTrusted();
			// SDK 报告扩展异常后会继续发起请求。先绑定工作区，再读取可选指令。
			options.cwd = workspace.root;
			options.contextFiles = [];
			await prepareRuntimePrompt(options, sshAgentProject(workspace, trusted), workspace.platform,
				() => collectModelInvocableSkillIndex(options.skills, project, trusted));
			if (!includeContext || options.forceSystemPrompt !== undefined) return;
			const personal = await directoryInstruction(getAgentDir());
			if (personal) options.sections.project_context = formatProjectContext([personal], workspace.root, workspace.platform);
			if (trusted) {
				const instructions = await workspace.instructions();
				if (instructions.length) options.sections.project_context = [options.sections.project_context, formatProjectContext(instructions, workspace.root, workspace.platform)].filter(Boolean).join("\n\n");
			}
		},
	};
	return {
		...agents, prompt, workspace, isProjectTrusted: isTrustedSshProject.bind(null, localState),
		templates: () => new SshPromptTemplates(workspace, localState),
		bind: (pi: ExtensionAPI) => bindSshWorkspace(pi, workspace, localState, skills !== "off", project),
	};
}

export type SshExtensionSession = ReturnType<typeof createSshSession>;

function bindSshWorkspace(pi: ExtensionAPI, workspace: SshWorkspace, localState: string, enableSkills: boolean, project: RemoteProjectSkills | undefined) {
	pi.registerFlag("ssh", { type: "string", description: `Use ${SSH_TARGET_SYNTAX} (default: remote $HOME)` });
	const label = `SSH ${workspace.host}`;
	const host = workspace.fileTools();
	const localSkills = enableSkills ? new LocalFileTools() : undefined;
	const files = new SshFileRoutes(host, localSkills, project?.id);
	const skills = { paths: workspace.paths, realpathExisting: workspace.realpathExisting, projectId: project?.id };
	if (project) {
		pi.on("resources_discover", async (_event, ctx) => {
			if (!isTrustedSshProject(localState, ctx)) return;
			const existing = new Set(pi.getCommands().filter(c => c.source === "skill" && !project.isIndexFile(c.sourceInfo.path)).map(c => c.name.slice("skill:".length)));
			return { skillPaths: await project.discover(existing, message => ctx.ui.notify(message, "warning")) };
		});
		pi.on("session_shutdown", () => project.dispose());
	}
	pi.on("session_before_switch", (event, ctx) => {
		const target = event.targetSessionFile;
		// /import 在复制前只提供尚不存在的目标；实际会话仍由 ctx.cwd 验证。
		if (event.reason !== "resume" || !target || !existsSync(target)) return;
		try {
			if (isSshSessionCwd(SessionManager.open(target).getCwd(), localState)) return;
			ctx.ui.notify("Session belongs to another workspace. Use --fork to start a branch here.", "warning");
		} catch (error) {
			ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
		}
		return { cancel: true };
	});
	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setStatus("workspace", `${label}:${workspace.root}`);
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
		if (!isSshSessionCwd(ctx.cwd, localState)) throw new Error("Session belongs to a different workspace");
		const script = await resolveShellSkillPaths("bash", { command }, ctx, options.signal, skills);
		if (script.kind === "error") throw new Error(script.message);
		try { return await workspace.shell.execBash(script.command, options.onData, options.signal); }
		finally { pi.events.emit("opi:ssh-user-bash-end", undefined); }
	} } }));
	pi.on("tool_call", (event, ctx) => {
		const tool = pi.getAllTools().find(({ name }) => name === event.toolName);
		if (!isSshSessionCwd(ctx.cwd, localState) || !tool || !canRunTool(tool)) return { block: true, reason: "Tool is not bound to this workspace" };
	});
	return { lsp: host, shell: createShellCalls({ workspace, skills }), ssh: { workspace, files, label },
		files: bindFileWorkspace(files), project };
}
