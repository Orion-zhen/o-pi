import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../../platform/record.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { isNativeError } from "../../workspace/filesystem/kernel/native-error.ts";
import { parseFrontmatter } from "../../workspace/resources/frontmatter.ts";

export interface AgentDefinition {
	name: string;
	description: string;
	model?: string;
	tools: string[];
	filePath: string;
}

export async function discoverAgents() {
	const dir = join(getAgentDir(), "agents");
	const warnings: string[] = [];
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch (error) {
		if (!isAgentPathError(error)) throw error;
		if (!isNativeError(error, "not-found")) warnings.push(`Cannot read agents directory: ${dir}: ${errorMessage(error)}`);
		return { agents: [], warnings };
	}

	// 按文件名决定同名预设的优先级，展示时按预设名排序。
	const files = entries.filter(entry => entry.name.endsWith(".md") && (entry.isFile() || entry.isSymbolicLink()))
		.map(entry => entry.name).sort();
	const byName = new Map<string, AgentDefinition>();
	for (const file of files) {
		const filePath = join(dir, file);
		let content: string;
		try { content = await readFile(filePath, "utf8"); }
		catch (error) {
			if (!isAgentPathError(error)) throw error;
			warnings.push(`${filePath}: ${errorMessage(error)}`);
			continue;
		}
		let agent: AgentDefinition;
		try { agent = parseAgentFile(content, filePath, warnings); }
		catch (error) { warnings.push(`${filePath}: ${errorMessage(error)}`); continue; }
		if (byName.has(agent.name)) warnings.push(`Duplicate agent ignored: ${agent.name} (${filePath})`);
		else byName.set(agent.name, agent);
	}
	return { agents: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), warnings };
}

function isAgentPathError(error: unknown): boolean {
	const codes = ["not-found", "not-directory", "is-directory", "access-denied", "invalid-path", "changed"] as const;
	return codes.some(code => isNativeError(error, code));
}

function parseAgentFile(content: string, filePath: string, warnings: string[]): AgentDefinition {
	const { frontmatter } = parseFrontmatter(content);
	if (!isRecord(frontmatter)) throw new Error("frontmatter must be an object.");
	for (const key of Object.keys(frontmatter)) {
		if (!["name", "description", "model", "tools"].includes(key)) warnings.push(`${filePath}: ignored unknown frontmatter field "${key}"`);
	}
	const tools = parseTools(frontmatter.tools);
	const { model } = frontmatter;
	if (model !== undefined && (typeof model !== "string" || !model.trim())) throw new Error("model must be a non-empty string.");
	return {
		name: requireString(frontmatter.name, "name"),
		description: requireString(frontmatter.description, "description"),
		...(model !== undefined ? { model: model.trim() } : {}),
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

function requireString(value: unknown, field: string): string {
	if (typeof value === "string" && value.trim() !== "") return value.trim();
	throw new Error(`${field} is required.`);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
