import type { WorkspaceSite } from "../../workspace/site.ts";
import type { ProjectText } from "../../workspace/resources/text.ts";
import { parseFrontmatter } from "../../workspace/resources/frontmatter.ts";
import type { PreparedPrompt, SystemPromptOptions as PromptOptions } from "./options.ts";
import { discoverAgents } from "../resources/agents.ts";
import type { ProjectSkillIndex } from "../skills/types.ts";
import { collectModelInvocableSkillIndex } from "../skills/loader.ts";
import { formatInstruction } from "./project-context.ts";
import { escapeXml, normalizeLineEndings } from "./render.ts";

export interface PromptWorkspace {
	prepare(options: PromptOptions, ctx: PromptContext): Promise<PreparedPrompt>;
}

type PromptContext = { cwd: string; isProjectTrusted(): boolean };

export function workspacePrompt(site: WorkspaceSite, resources: {
	profile?: string | undefined;
	project?: ProjectSkillIndex | undefined;
	loadInputs(ctx: PromptContext): Promise<{ system: string | undefined; append: string | undefined; files: ProjectText[] }>;
}): PromptWorkspace {
	const { platform } = site;
	const { profile } = resources;
	return { async prepare(options, ctx) {
		const root = site.cwd(ctx);
		const cwd = platform === "win32" ? root.replaceAll("\\", "/") : root;
		const sections: Record<string, string> = {
			cwd: `Date: ${formatLocalDate(new Date())}\nOS: ${escapeXml(getSystemInfo(platform))}\nWorkspace: ${escapeXml(cwd)}`,
			...options.discovery,
		};
		const { system, append, files } = await resources.loadInputs(ctx);
		const main = profile === undefined;
		const customPrompt = main ? mainRole(system) : subagentRole(profile);
		if (options.selectedTools.length) sections.tool_policy = formatToolPolicy(options.toolGuidelines);
		if (options.visibleTools.includes("subagent")) sections.subagent_policy = SUBAGENT_POLICY;
		if (main && options.selectedTools.includes("skill")) {
			const skills = collectModelInvocableSkillIndex(options.skills, ctx, resources.project);
			if (skills.length) {
				sections.skill_policy = SKILL_POLICY;
				sections.skills = formatSkillIndex(skills);
			}
		}
		const extra = append?.trim();
		if (extra) sections.append_system_prompt = normalizeLineEndings(extra);
		if (main && options.selectedTools.includes("subagent")) {
			const { agents } = await discoverAgents();
			if (agents.length > 0) sections.subagents = agents.map(agent => `- ${agent.name}: ${agent.description}`).join("\n");
		}
		if (files.length) {
			sections.project_context = files.map(file => formatInstruction(file, cwd, platform)).join("\n\n");
		}
		return { customPrompt, sections };
	} };
}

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

function mainRole(system: string | undefined): string {
	return system
		? `<custom_prompt>\n${normalizeLineEndings(system)}\n</custom_prompt>`
		: ROLE;
}

function subagentRole(profile: string): string {
	if (!profile) throw new Error("Subagent Agent Markdown is required.");
	const { body } = parseFrontmatter(normalizeLineEndings(profile));
	return [
		"<subagent_role>",
		"You are a subagent working for the primary agent. Complete the assigned task within its scope and return the result to the primary agent. You ALWAYS respond in user's language.",
		...(body.trim() ? ["", body.trim()] : []),
		"</subagent_role>",
	].join("\n");
}

function formatToolPolicy(guidelines: string[]): string {
	return formatRules([
		"Use the narrowest suitable tool.",
		"Parallelize independent tool calls. Sequence dependent calls.",
		"Retrieve again only if context is incomplete or stale.",
		...guidelines,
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
