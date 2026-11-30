import type { ProjectText } from "../project-resources/text.ts";
import { agentFiles, projectAgentFiles } from "./definitions.ts";
import path from "node:path";
import { getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { AgentDefinition, AgentDiscovery, SubagentConfig, SubagentSource } from "./types.ts";
import { loadSubagentConfig } from "./config.ts";

export interface AgentProject {
	configProject?: import("../config/loader.ts").ConfigProject;
	projectAgents?(add: (file: ProjectText | string) => void): Promise<void>;
}

export function localAgentProject({ cwd }: { cwd: string }): AgentProject {
	return { configProject: cwd, async projectAgents(add) { for await (const file of projectAgentFiles(cwd)) add(file); } };
}

export async function loadAgentCatalog(project: AgentProject) {
	const config = await loadSubagentConfig(project.configProject);
	return { config, ...await discoverAgents(project, config) };
}

const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls", "subagent"]);

/** 发现用户级 Agent，并在用户配置允许时发现最近项目根目录下的 Agent。 */
async function discoverAgents(project: AgentProject, config: SubagentConfig): Promise<AgentDiscovery> {
	const warnings: string[] = [];
	const userAgentsDir = path.join(getAgentDir(), "agents");
	const byName = new Map<string, AgentDefinition>();
	function add(file: ProjectText | string, source: SubagentSource) {
		if (typeof file === "string") { warnings.push(file); return; }
		let agent: AgentDefinition;
		try { agent = parseAgentFile(file.content, file.path, source, config, warnings); }
		catch (error) { warnings.push(`${file.path}: ${errorMessage(error)}`); return; }
		if (byName.has(agent.name)) {
			if (agent.source === "user" || !config.projectAgentsOverrideUser) {
				warnings.push(`Duplicate ${agent.source} agent ignored: ${agent.name} (${agent.filePath})`);
				return;
			}
			warnings.push(`Project agent overrides user agent: ${agent.name} (${agent.filePath})`);
		}
		byName.set(agent.name, agent);
	}
	for await (const file of agentFiles(userAgentsDir, "user")) add(file, "user");
	if (config.allowProjectAgents) await project.projectAgents?.(file => add(file, "project"));
	return {
		agents: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
		warnings,
	};
}

export function hasWriteCapability(tools: string[]): boolean {
	return tools.some((tool) => !READ_ONLY_TOOLS.has(tool));
}

/** 解析 Agent 实际可用工具：配置工具与 Pi 已注册工具的交集，不受主 Agent active tools 限制。 */
export function resolveSubagentTools(
	agent: AgentDefinition,
	config: SubagentConfig,
	registeredTools: string[],
): string[] {
	const configured = config.agentOverrides[agent.name]?.tools ?? agent.tools;
	const registeredSet = new Set(registeredTools);
	return configured.filter((tool) => tool !== "subagent" && registeredSet.has(tool));
}

function parseAgentFile(content: string, filePath: string, source: SubagentSource, config: SubagentConfig, warnings: string[]): AgentDefinition {
	const parsed = parseFrontmatter<Record<string, unknown>>(content);
	const frontmatter: unknown = parsed.frontmatter;
	if (!isRecord(frontmatter)) throw new Error("frontmatter must be an object.");
	const known = new Set(["name", "description", "fork", "model", "tools", "timeout_seconds", "retries", "auto_confirm"]);
	for (const key of Object.keys(frontmatter)) {
		if (!known.has(key)) warnings.push(`${filePath}: ignored unknown frontmatter field "${key}"`);
	}
	const tools = parseTools(frontmatter["tools"], config.defaultTools, filePath);
	const fork = parseFork(frontmatter["fork"]);
	const model = optionalString(frontmatter["model"], "model");
	const timeoutSeconds = optionalTimeout(frontmatter["timeout_seconds"]);
	const retries = optionalRetries(frontmatter["retries"]);
	const autoConfirm = optionalBoolean(frontmatter["auto_confirm"], "auto_confirm");
	return {
		name: requireString(frontmatter["name"], "name"),
		description: requireString(frontmatter["description"], "description"),
		body: parsed.body,
		fork,
		...(model !== undefined ? { model } : {}),
		tools,
		...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
		...(retries !== undefined ? { retries } : {}),
		...(autoConfirm !== undefined ? { autoConfirm } : {}),
		source,
		filePath,
	};
}

function parseTools(value: unknown, defaults: string[], filePath: string): string[] {
	if (value === undefined) return [...defaults];
	if (typeof value !== "string") throw new Error("tools must be a comma-separated string.");
	const tools = value.split(",").map((item) => item.trim());
	if (tools.length === 0 || tools.some((tool) => tool === "")) throw new Error("tools must not be empty.");
	if (tools.includes("subagent")) throw new Error("tools must not include subagent.");
	if (tools.some((tool) => /\s/.test(tool))) throw new Error(`tools contains an invalid name in ${filePath}.`);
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

function optionalBoolean(value: unknown, field: string): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "boolean") return value;
	throw new Error(`${field} must be a boolean.`);
}

function parseFork(value: unknown): boolean {
	if (value === undefined) return false;
	if (typeof value === "boolean") return value;
	throw new Error("fork must be a boolean.");
}

function optionalTimeout(value: unknown): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 3600) return value;
	throw new Error("timeout_seconds must be an integer between 1 and 3600.");
}

function optionalRetries(value: unknown): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 5) return value;
	throw new Error("retries must be an integer between 0 and 5.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
