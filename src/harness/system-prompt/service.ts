import { hostSite, type WorkspaceSite } from "../workspace/site.ts";
import { parseFrontmatter, type NormalizedBuildSystemPromptOptions as PromptOptions, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadAgentCatalog, localAgentProject, type AgentProject } from "../subagent/agents.ts";
import { loadForkSystemPrompt } from "../subagent/session-context.ts";
import type { ProjectSkillIndex } from "../skill-context/types.ts";
import { collectModelInvocableSkillIndex } from "../skill-context/loader.ts";
import { formatInstruction } from "./project-context.ts";
import { escapeXml, normalizeLineEndings } from "./render.ts";

export interface PromptWorkspace {
	cwd: WorkspaceSite["cwd"];
	prepare(options: PromptOptions, ctx: PromptContext): Promise<void>;
}

type PromptContext = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

export function workspacePrompt(site: WorkspaceSite, agentProject: (ctx: PromptContext) => AgentProject, resources: {
	accepts?(ctx: PromptContext): boolean;
	project?: ProjectSkillIndex | undefined;
	loadInputs?(options: PromptOptions, ctx: PromptContext): Promise<void>;
} = {}): PromptWorkspace {
	return { cwd: site.cwd, async prepare(options, ctx) {
		if (resources.accepts && !resources.accepts(ctx)) return;
		options.cwd = site.cwd(ctx);
		// SDK 在扩展异常后仍可能提交请求。读取指令前先移除不属于工作区的上下文。
		try {
			if (resources.loadInputs) {
				options.contextFiles = [];
				delete options.sections.project_context;
				if (process.env.PI_SUBAGENT_FORK !== "1") await resources.loadInputs(options, ctx);
			}
		} finally {
			const files = options.contextFiles;
			await prepareRuntimePrompt(options, agentProject(ctx), site.platform, resources.project, ctx);
			if (options.forceSystemPrompt === undefined && files.length) {
				options.sections.project_context = files.map(file => formatInstruction(file, options.cwd, site.platform)).join("\n\n");
			}
		}
	} };
}

export const localPrompt = workspacePrompt(hostSite, localAgentProject);

type SkillIndex = Array<{ name: string; description: string }>;

const ROLE = "<role>You are an agent working with the user toward their goals. You ALWAYS respond in user's language.</role>";
const SKILL_POLICY = [
	"Load the narrowest skill matching the requested outcome, not incidental steps.",
	"Resolve loaded-skill references under skill://<name>/ using file tools.",
].map((rule) => `- ${rule}`).join("\n");

/** 使用 Pi 的命名段落持久化提示词，避免每轮强制替换 leading prompt。 */
function applyPromptSections(
	options: PromptOptions,
	preamble: string,
	skills: SkillIndex,
	platform: NodeJS.Platform,
	extraSections: Record<string, string> = {},
): void {
	const cwd = platform === "win32" ? options.cwd.replaceAll("\\", "/") : options.cwd;
	const sections: Record<string, string> = { ...options.sections };
	if (options.selectedTools.length) sections.tool_policy = formatToolPolicy(options);
	if (options.selectedTools.includes("skill") && skills.length > 0) {
		sections.skill_policy = SKILL_POLICY;
		sections.skills = formatSkillIndex(skills);
	}
	const append = options.appendSystemPrompt.trim();
	if (append) sections.append_system_prompt = normalizeLineEndings(append);
	Object.assign(sections, extraSections);
	// Pi 固定生成 cwd 段落，用同一段承载运行时信息，避免重复工作目录。
	sections.cwd = `Date: ${formatLocalDate(new Date())}\nOS: ${escapeXml(getSystemInfo(platform))}\nWorkspace: ${escapeXml(cwd)}`;
	options.customPrompt = preamble;
	options.appendSystemPrompt = "";
	options.contextFiles = [];
	options.skills = [];
	options.sections = sections;
}

function mainRole(options: PromptOptions): string {
	return options.customPrompt
		? `<custom_prompt>\n${normalizeLineEndings(options.customPrompt)}\n</custom_prompt>`
		: ROLE;
}

function subagentRole(options: PromptOptions): string {
	if (!options.customPrompt) throw new Error("Subagent Agent Markdown is required.");
	const { body } = parseFrontmatter(normalizeLineEndings(options.customPrompt));
	return [
		"<subagent_role>",
		"You are a subagent working for the primary agent. Complete the assigned task within its scope and return the result to the primary agent. You ALWAYS respond in user's language.",
		...(body.trim() ? ["", body.trim()] : []),
		"</subagent_role>",
	].join("\n");
}

function formatToolPolicy(options: PromptOptions): string {
	const rules = [
		"Use the narrowest suitable tool.",
		"Parallelize independent tool calls. Sequence dependent calls.",
		"Retrieve again only if context is incomplete or stale.",
		...options.selectedTools.filter(name => !options.hiddenTools.includes(name)).flatMap(name => options.toolGuidelines[name] ?? []),
		...options.promptGuidelines,
	].map((rule) => rule.trim()).filter(Boolean);
	return [...new Set(rules)].map((rule) => `- ${rule}`).join("\n");
}

function formatSkillIndex(skills: SkillIndex): string {
	return skills.map(({ name, description }) => `- ${name}: ${escapeXml(description.replace(/\s+/g, " ").trim())}`).join("\n");
}

function getSystemInfo(platform: NodeJS.Platform): string {
	if (platform === "linux") return "Linux";
	if (platform === "darwin") return "macOS";
	if (platform === "win32") return "Windows";
	return platform;
}

function formatLocalDate(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function prepareRuntimePrompt(options: PromptOptions, agentsProject: AgentProject, platform: NodeJS.Platform,
	project: ProjectSkillIndex | undefined, ctx: PromptContext): Promise<void> {
	if (process.env.PI_SUBAGENT_FORK === "1") {
		const file = process.env.PI_SUBAGENT_FORK_SYSTEM_PROMPT_FILE;
		if (!file) throw new Error("fork setup error: PI_SUBAGENT_FORK_SYSTEM_PROMPT_FILE is unavailable");
		// fork 必须逐字继承父请求，不按子进程环境重建指令。
		options.forceSystemPrompt = await loadForkSystemPrompt(file);
		return;
	}
	if (process.env.PI_SUBAGENT_CHILD === "1") return applyPromptSections(options, subagentRole(options), [], platform);
	const extraSections: Record<string, string> = {};
	if (options.selectedTools.includes("subagent")) {
		const { agents } = await loadAgentCatalog(agentsProject);
		if (agents.length > 0) extraSections.subagents = agents.map((agent) => `- ${agent.name}: ${agent.description}`).join("\n");
	}
	const skills = collectModelInvocableSkillIndex(options.skills, ctx, project);
	applyPromptSections(options, mainRole(options), skills, platform, extraSections);
}
