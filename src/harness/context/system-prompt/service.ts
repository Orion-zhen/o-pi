import { hostSite, type WorkspaceSite } from "../../workspace/site.ts";
import { parseFrontmatter } from "../../workspace/resources/frontmatter.ts";
import type { NormalizedBuildSystemPromptOptions as PromptOptions } from "./options.ts";
import { subagentChildMode } from "../../tools/subagent/constants.ts";
import { discoverAgents } from "../../tools/subagent/profiles/discovery.ts";
import type { ProjectSkillIndex } from "../skills/types.ts";
import { collectModelInvocableSkillIndex } from "../skills/loader.ts";
import { formatInstruction } from "./project-context.ts";
import { escapeXml, normalizeLineEndings } from "./render.ts";

export interface PromptWorkspace {
	cwd: WorkspaceSite["cwd"];
	prepare(options: PromptOptions, ctx: PromptContext): Promise<void>;
}

type PromptContext = { cwd: string; isProjectTrusted(): boolean };

export function workspacePrompt(site: WorkspaceSite, resources: {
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
				await resources.loadInputs(options, ctx);
			}
		} finally {
			const files = options.contextFiles;
			await prepareRuntimePrompt(options, site.platform, resources.project, ctx);
			if (options.forceSystemPrompt === undefined && files.length) {
				options.sections.project_context = files.map(file => formatInstruction(file, options.cwd, site.platform)).join("\n\n");
			}
		}
	} };
}

export const localPrompt = workspacePrompt(hostSite);

type SkillIndex = Array<{ name: string; description: string }>;

const ROLE = "<role>You are an agent working with the user toward their goals. You ALWAYS respond in user's language.</role>";
const SUBAGENT_POLICY = formatRules([
	"Define success. Assign each deliverable one owner, including yourself.",
	"Request findings with concise evidence. Investigate only your own deliverables unless a specific gap or conflict could change a conclusion.",
	"Once the evidence covers the request, synthesize and stop.",
]);
const SKILL_POLICY = formatRules([
	"Load the narrowest skill matching the requested outcome, not incidental steps.",
	"Resolve loaded-skill references under skill://<name>/ using file tools.",
]);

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
	if (options.selectedTools.includes("subagent") && !options.hiddenTools.includes("subagent")) sections.subagent_policy = SUBAGENT_POLICY;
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
	const tools = options.selectedTools.filter(name => !options.hiddenTools.includes(name));
	return formatRules([
		"Use the narrowest suitable tool.",
		"Parallelize independent tool calls. Sequence dependent calls.",
		"Retrieve again only if context is incomplete or stale.",
		...tools.flatMap(name => options.toolGuidelines[name] ?? []),
		...options.promptGuidelines,
	]);
}

function formatRules(rules: string[]): string {
	return [...new Set(rules.map(rule => rule.trim()).filter(Boolean))].map(rule => `- ${rule}`).join("\n");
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

async function prepareRuntimePrompt(options: PromptOptions, platform: NodeJS.Platform,
	project: ProjectSkillIndex | undefined, ctx: PromptContext): Promise<void> {
	if (subagentChildMode() === "preset") return applyPromptSections(options, subagentRole(options), [], platform);
	const extraSections: Record<string, string> = {};
	if (options.selectedTools.includes("subagent")) {
		const { agents } = await discoverAgents();
		if (agents.length > 0) extraSections.subagents = agents.map((agent) => `- ${agent.name}: ${agent.description}`).join("\n");
	}
	const skills = collectModelInvocableSkillIndex(options.skills, ctx, project);
	applyPromptSections(options, mainRole(options), skills, platform, extraSections);
}
