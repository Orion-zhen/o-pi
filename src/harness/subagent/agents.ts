import type { NativeFileSystem } from "../filesystem/contracts/native.ts";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { BoundedFileReadError } from "../filesystem/kernel/read-bounded-file.ts";
import { readProjectResourceText } from "../prompt-resources/project-text.ts";
import path from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { AgentDefinition, AgentDiscovery, SshAgentContext, SubagentConfig, SubagentSource } from "./types.ts";
import { loadSubagentConfig } from "./config.ts";

export async function loadAgentCatalog(cwd: string, ssh?: SshAgentContext) {
	const config = await loadSubagentConfig(ssh ? undefined : cwd);
	return { config, ...await discoverAgents(cwd, config, ssh) };
}

const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls", "subagent"]);

/** 发现用户级 Agent，并在用户配置允许时发现最近项目根目录下的 Agent。 */
export async function discoverAgents(cwd: string, config: SubagentConfig, ssh?: SshAgentContext): Promise<AgentDiscovery> {
	const warnings: string[] = [];
	const userAgentsDir = path.join(getAgentDir(), "agents");
	const local = new NodeNativeFileSystem();
	const fs = ssh?.workspace.native ?? local;
	const paths = ssh ? path.posix : path;
	const projectDir = config.allowProjectAgents && (!ssh || ssh.trusted)
		? await findAncestorDirectory(ssh?.workspace.root ?? cwd, paths.join(CONFIG_DIR_NAME, "agents"), fs, paths) : undefined;
	const userAgents = await loadAgentsFromDir(userAgentsDir, "user", config, warnings, local, path);
	const projectAgents = projectDir === undefined ? [] : await loadAgentsFromDir(projectDir, "project", config, warnings, fs, paths);

	const byName = new Map<string, AgentDefinition>();
	for (const agent of [...userAgents, ...projectAgents]) {
		if (byName.has(agent.name)) {
			if (agent.source === "user" || !config.projectAgentsOverrideUser) {
				warnings.push(`Duplicate ${agent.source} agent ignored: ${agent.name} (${agent.filePath})`);
				continue;
			}
			warnings.push(`Project agent overrides user agent: ${agent.name} (${agent.filePath})`);
		}
		byName.set(agent.name, agent);
	}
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

function isAgentPathError(error: unknown): boolean {
	const codes = ["not-found", "not-directory", "is-directory", "access-denied", "invalid-path", "changed"] as const;
	return codes.some(code => isNativeError(error, code));
}

async function loadAgentsFromDir(
	dir: string,
	source: SubagentSource,
	config: SubagentConfig,
	warnings: string[],
	fs: NativeFileSystem, paths: typeof path.posix,
): Promise<AgentDefinition[]> {
	let entries;
	let root = dir;
	try {
		if (source === "project") root = await fs.realpath(dir);
		entries = await fs.readdir(root);
	} catch (error) {
		if (isNativeError(error, "not-found")) return [];
		if (!isAgentPathError(error)) throw error;
		warnings.push(`Cannot read agents directory: ${dir}: ${errorMessage(error)}`);
		return [];
	}

	const agents: AgentDefinition[] = [];
	for (const entry of entries) {
		if (!entry.name.endsWith(".md") || (entry.kind !== "file" && entry.kind !== "symlink")) continue;
		const filePath = paths.join(dir, entry.name);
		let content: string;
		try {
			if (source === "project") {
				const real = await fs.realpath(paths.join(root, entry.name));
				if (!real.startsWith(root + paths.sep)) {
					warnings.push(`Project agent rejected outside project .pi/agents: ${filePath}`);
					continue;
				}
				content = await readProjectResourceText(fs, real);
			} else {
				content = new TextDecoder().decode(await fs.read(filePath));
			}
		} catch (error) {
			if (!(error instanceof BoundedFileReadError) && !isAgentPathError(error)) throw error;
			warnings.push(`${filePath}: ${errorMessage(error)}`);
			continue;
		}
		try {
			agents.push(parseAgentFile(content, filePath, source, config, warnings));
		} catch (error) {
			warnings.push(`${filePath}: ${errorMessage(error)}`);
		}
	}
	return agents;
}

function parseAgentFile(content: string, filePath: string, source: SubagentSource, config: SubagentConfig, warnings: string[]): AgentDefinition {
	const parsed = parseFrontmatter<Record<string, unknown>>(content);
	const frontmatter: unknown = parsed.frontmatter;
	if (!isRecord(frontmatter)) throw new Error("frontmatter must be an object.");
	const known = new Set(["name", "description", "fork", "model", "tools", "timeout_ms", "retries", "auto_confirm"]);
	for (const key of Object.keys(frontmatter)) {
		if (!known.has(key)) warnings.push(`${filePath}: ignored unknown frontmatter field "${key}"`);
	}
	const tools = parseTools(frontmatter["tools"], config.defaultTools, filePath);
	const fork = parseFork(frontmatter["fork"]);
	const model = optionalString(frontmatter["model"], "model");
	const timeoutMs = optionalTimeout(frontmatter["timeout_ms"]);
	const retries = optionalRetries(frontmatter["retries"]);
	const autoConfirm = optionalBoolean(frontmatter["auto_confirm"], "auto_confirm");
	return {
		name: requireString(frontmatter["name"], "name"),
		description: requireString(frontmatter["description"], "description"),
		body: parsed.body,
		fork,
		...(model !== undefined ? { model } : {}),
		tools,
		...(timeoutMs !== undefined ? { timeoutMs } : {}),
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

export async function findAncestorDirectory(cwd: string, directory: string, fs: NativeFileSystem, paths: typeof path.posix): Promise<string | undefined> {
	for (let dir = paths.resolve(cwd); ; dir = paths.dirname(dir)) {
		const candidate = paths.join(dir, directory);
		try {
			if ((await fs.stat(candidate)).kind === "directory") return candidate;
		} catch (error) {
			if (!isNativeError(error, "not-found") && !isNativeError(error, "not-directory")) throw error;
		}
		if (paths.dirname(dir) === dir) return undefined;
	}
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
	if (typeof value === "number" && Number.isInteger(value) && value >= 1_000 && value <= 3_600_000) return value;
	throw new Error("timeout_ms must be an integer between 1000 and 3600000.");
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
