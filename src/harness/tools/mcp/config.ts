import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMcpServerOverride, mcpNamespace } from "@earendil-works/pi-mcp";
import type { LocalMcpServerEntry } from "./types.ts";
import { isRecord } from "../../platform/record.ts";
import { validateMcpServerConfig } from "./validate.ts";

const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"];
interface McpConfigState {
	servers: Map<string, LocalMcpServerEntry>;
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
	if (parsed.autoEnableCodemode !== undefined && typeof parsed.autoEnableCodemode !== "boolean") {
		errors.push(`${path}: autoEnableCodemode must be a boolean`);
	}
	for (const [name, value] of Object.entries(parsed.mcpServers ?? {})) {
		let raw = value;
		let owner = scope;
		if (scope === "project" && isRecord(value) && isMcpServerOverride(value)) {
			const base = servers.get(name);
			if (!base) {
				errors.push(`${path}: server "${name}" needs "command" or "url", or a global server to override`);
				continue;
			}
			if (Object.keys(value).some(key => !OVERRIDE_KEYS.includes(key))) {
				errors.push(`${path}: server "${name}": an override can only set ${OVERRIDE_KEYS.join(", ")}`);
				continue;
			}
			raw = { ...base.config, ...value };
			owner = base.scope;
		}
		const server = validateMcpServerConfig(name, raw);
		if (typeof server === "string") {
			errors.push(`${path}: ${server}`);
			continue;
		}
		// 不同服务名不能占用同一个工具命名空间。
		const clash = [...servers.keys()].find((other) => other !== name && mcpNamespace(other) === mcpNamespace(name));
		if (clash) {
			errors.push(`${path}: server "${name}" conflicts with "${clash}"`);
			continue;
		}
		if (owner === "project" && server.kind === "http" && server.config.auth) {
			errors.push(`${path}: server "${name}": auth is only allowed in the global mcp.json`);
			continue;
		}
		servers.set(name, { name, scope: owner, ...server });
	}
}

export function loadMcpConfig(options: { agentDir?: string; cwd: string; projectTrusted: boolean }) {
	const state: McpConfigState = { servers: new Map(), errors: [] };
	if (options.agentDir) readConfigFile(join(options.agentDir, "mcp.json"), "global", state);
	if (options.projectTrusted) readConfigFile(join(options.cwd, ".pi", "mcp.json"), "project", state);
	return { servers: [...state.servers.values()], errors: state.errors };
}
