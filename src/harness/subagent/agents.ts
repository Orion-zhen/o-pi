import { agentFiles } from "./definitions.ts";
import path from "node:path";
import { getAgentDir } from "../session/paths.ts";
import { parseFrontmatter } from "../project-resources/frontmatter.ts";
import type { AgentDefinition, AgentDiscovery, SubagentConfig } from "./types.ts";

export async function discoverAgents(): Promise<AgentDiscovery> {
	const warnings: string[] = [];
	const userAgentsDir = path.join(getAgentDir(), "agents");
	const byName = new Map<string, AgentDefinition>();
	for await (const file of agentFiles(userAgentsDir)) {
		if (typeof file === "string") { warnings.push(file); continue; }
		let agent: AgentDefinition;
		try { agent = parseAgentFile(file.content, file.path, warnings); }
		catch (error) { warnings.push(`${file.path}: ${errorMessage(error)}`); continue; }
		if (byName.has(agent.name)) {
			warnings.push(`Duplicate agent ignored: ${agent.name} (${agent.filePath})`);
			continue;
		}
		byName.set(agent.name, agent);
	}
	return {
		agents: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
		warnings,
	};
}

export function agentSettings(
	agent: AgentDefinition,
	config: SubagentConfig,
	availableTools: ReadonlySet<string>,
	parentModel: string | undefined,
) {
	return {
		model: agent.model ?? config.defaultModel ?? parentModel,
		tools: agent.tools.filter(tool => availableTools.has(tool)),
	};
}

function parseAgentFile(content: string, filePath: string, warnings: string[]): AgentDefinition {
	const parsed = parseFrontmatter<Record<string, unknown>>(content);
	const frontmatter: unknown = parsed.frontmatter;
	if (!isRecord(frontmatter)) throw new Error("frontmatter must be an object.");
	const known = new Set(["name", "description", "model", "tools"]);
	for (const key of Object.keys(frontmatter)) {
		if (!known.has(key)) warnings.push(`${filePath}: ignored unknown frontmatter field "${key}"`);
	}
	const tools = parseTools(frontmatter["tools"]);
	const model = optionalString(frontmatter["model"], "model");
	return {
		name: requireString(frontmatter["name"], "name"),
		description: requireString(frontmatter["description"], "description"),
		...(model !== undefined ? { model } : {}),
		tools,
		filePath,
	};
}

function parseTools(value: unknown): string[] {
	if (value === undefined) throw new Error("tools is required.");
	if (value === null || (typeof value === "string" && value.trim() === "")) return [];
	if (typeof value !== "string") throw new Error("tools must be a comma-separated string.");
	const tools = value.split(",").map((item) => item.trim());
	if (tools.includes("")) throw new Error("tools contains an empty name.");
	if (tools.includes("subagent")) throw new Error("tools must not include subagent.");
	if (tools.some((tool) => /\s/.test(tool))) throw new Error("tools contains an invalid name.");
	if (new Set(tools).size !== tools.length) throw new Error("tools must not contain duplicates.");
	return tools;
}

function optionalString(value: unknown, field: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "string" && value.trim() !== "") return value.trim();
	throw new Error(`${field} must be a non-empty string.`);
}

function requireString(value: unknown, field: string): string {
	if (typeof value === "string" && value.trim() !== "") return value.trim();
	throw new Error(`${field} is required.`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
