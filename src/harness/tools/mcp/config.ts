import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { lockMcpFile } from "./client/credential-file.ts";
import { join } from "node:path";
import { isMcpServerOverride, mcpNamespace } from "@earendil-works/pi-mcp";
import type { McpServerEntry, LoadedMcpConfig, McpExposure } from "./types.ts";
import { isRecord } from "../../platform/record.ts";
import { validateMcpServerConfig } from "./validate.ts";

const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"];
interface McpConfigState {
	servers: Map<string, McpServerEntry>;
	autoEnableCodemode?: boolean;
	errors: string[];
}

function readConfigFile(path: string, scope: "global" | "project", state: McpConfigState): void {
	const { servers, errors } = state;
	if (!existsSync(path)) return;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, ""));
	} catch (error) {
		errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
		return;
	}
	if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
		errors.push(`${path}: expected an object with an "mcpServers" object`);
		return;
	}
	if (typeof parsed.autoEnableCodemode === "boolean") state.autoEnableCodemode = parsed.autoEnableCodemode;
	else if (parsed.autoEnableCodemode !== undefined) errors.push(`${path}: autoEnableCodemode must be a boolean`);
	for (const [name, value] of Object.entries(parsed.mcpServers ?? {})) {
		if (scope === "project" && isRecord(value) && isMcpServerOverride(value)) {
			const base = servers.get(name);
			const extra = Object.keys(value).filter((key) => !OVERRIDE_KEYS.includes(key));
			if (!base) {
				errors.push(`${path}: server "${name}" needs "command" or "url", or a global server to override`);
			} else if (extra.length > 0) {
				errors.push(`${path}: server "${name}": an override can only set ${OVERRIDE_KEYS.join(", ")}`);
			} else {
				const config = validateMcpServerConfig(name, { ...base.config, ...value });
				if (typeof config === "string") errors.push(`${path}: ${config}`);
				else servers.set(name, { ...base, config, override: path });
			}
			continue;
		}
		const config = validateMcpServerConfig(name, value);
		if (typeof config === "string") {
			errors.push(`${path}: ${config}`);
			continue;
		}
		// 不同服务名不能占用同一个工具命名空间。
		const clash = [...servers.keys()].find((other) => other !== name && mcpNamespace(other) === mcpNamespace(name));
		if (clash) {
			errors.push(`${path}: server "${name}" conflicts with "${clash}"`);
			continue;
		}
		if (scope === "project" && "url" in config && config.auth) {
			errors.push(`${path}: server "${name}": auth is only allowed in the global mcp.json`);
			continue;
		}
		servers.set(name, { name, config, source: path, scope });
	}
}

export function loadMcpConfig(options: { agentDir?: string; cwd: string; projectTrusted: boolean }): LoadedMcpConfig {
	const state: McpConfigState = { servers: new Map(), errors: [] };
	if (options.agentDir) readConfigFile(join(options.agentDir, "mcp.json"), "global", state);
	const projectConfig = options.projectTrusted ? join(options.cwd, ".pi", "mcp.json") : undefined;
	if (projectConfig) readConfigFile(projectConfig, "project", state);
	return {
		servers: [...state.servers.values()],
		...(state.autoEnableCodemode === undefined ? {} : { autoEnableCodemode: state.autoEnableCodemode }),
		errors: state.errors,
		...(projectConfig ? { projectConfig } : {}),
	};
}

/** 远端会话只能编辑宿主上的完整服务定义。 */
export function updateMcpServerConfig(path: string, name: string, patch: { enabled?: boolean; exposure?: McpExposure }) {
	const release = lockMcpFile(path);
	try {
		const document: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, ""));
		const server = isRecord(document) && isRecord(document.mcpServers) && document.mcpServers[name];
		if (!isRecord(server)) throw new Error(`${path} does not define MCP server "${name}"`);
		if (patch.enabled === true) delete server.enabled;
		else if (patch.enabled === false) server.enabled = false;
		if (patch.exposure === "codemode") delete server.exposure;
		else if (patch.exposure !== undefined) server.exposure = patch.exposure;
		writeFileSync(path, JSON.stringify(document, null, 2) + "\n");
	} finally { release(); }
}
