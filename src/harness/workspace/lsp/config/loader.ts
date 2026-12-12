import {
	CONFIG_DEFINITIONS,
	ConfigError,
	type ConfigProject,
	configSchema,
	loadConfigLayers,
	userAgentConfigPath,
	validateConfigLayer,
} from "../../config/loader.ts";
import { mergeConfigValues } from "../../config/values.ts";
import { compileServerRoutes } from "./routing.ts";
import type { LoadedLspConfig, LspConfig, LspConfigResult, LspJsonValue, LspLanguageRoute, LspServerConfig, LspTransport } from "../types.ts";

type RawSelectors = string | string[];

type TcpEndpoint = { host: string; port: number };
type ServerTransport = { command: [string, ...string[]]; tcp?: never } | { command?: never; tcp: TcpEndpoint };

type ConfiguredServer = ServerTransport & {
	enabled?: boolean;
	fallback?: boolean;
	languages: Record<string, RawSelectors>;
	init?: LspJsonValue;
	settings?: LspJsonValue;
};

interface RawLspConfig extends Partial<Omit<LspConfig, "diagnostics" | "grep" | "servers">> {
	diagnostics?: Partial<LspConfig["diagnostics"]>;
	grep?: Partial<LspConfig["grep"]>;
	servers?: Record<string, Partial<ConfiguredServer>>;
}

interface CompleteLspConfig extends Omit<LspConfig, "servers"> {
	servers: Record<string, ConfiguredServer>;
}

/** 项目配置可选，排除路径在工作区所在的机器上解析。 */
export async function loadLspConfig(projectCwd?: ConfigProject): Promise<LoadedLspConfig> {
	const [defaults, ...overrides] = await loadConfigLayers(CONFIG_DEFINITIONS.lsp, projectCwd);
	validateConfigLayer(CONFIG_DEFINITIONS.lsp, defaults);
	let raw = defaults.value as RawLspConfig;
	let configPath = defaults.path;
	for (const layer of overrides) {
		const overlay = layer.value as RawLspConfig;
		if (layer.kind === "user" && overlay.servers !== undefined) delete raw.servers;
		raw = mergeConfigValues(raw, overlay) as RawLspConfig;
		if (layer.kind === "project") {
			// 项目层按服务器合并，但 TCP 端点必须整体替换。
			for (const [id, server] of Object.entries(overlay.servers ?? {})) {
				const target = raw.servers?.[id];
				if (target && server.tcp !== undefined) target.tcp = server.tcp;
			}
		}
		configPath = layer.path;
	}
	validateRawConfig(raw, configPath);
	return { path: configPath, config: { ...raw, servers: normalizeServers(raw.servers, configPath) } };
}

export async function loadLspConfigResult(projectCwd?: ConfigProject): Promise<LspConfigResult> {
	try {
		return await loadLspConfig(projectCwd);
	} catch (error) {
		const path = error instanceof ConfigError ? error.details?.path : undefined;
		return {
			path: typeof path === "string" ? path : userAgentConfigPath(CONFIG_DEFINITIONS.lsp),
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

function validateRawConfig(raw: RawLspConfig, configPath: string): asserts raw is CompleteLspConfig {
	const { validator } = configSchema(CONFIG_DEFINITIONS.lsp);
	if (!validator.check(raw)) {
		throw new ConfigError("lsp config does not match schema.", {
			path: configPath,
			errors: validator.errors(raw),
		});
	}
}

function normalizeServers(servers: Record<string, ConfiguredServer>, configPath: string): LspServerConfig[] {
	const normalized = Object.entries(servers).map(([id, server]) => ({
		id,
		enabled: server.enabled ?? true,
		fallback: server.fallback ?? false,
		transport: normalizeTransport(server),
		routes: normalizeLanguages(id, server.languages, configPath),
		...(server.init !== undefined ? { initializationOptions: server.init } : {}),
		...(server.settings !== undefined ? { settings: server.settings } : {}),
	}));
	for (const server of normalized) compileServerRoutes(server, configPath);
	return normalized;
}

function normalizeTransport(server: ServerTransport): LspTransport {
	if (server.command !== undefined) {
		const [command, ...args] = server.command;
		return { type: "stdio", command, args };
	}
	return { type: "tcp", ...server.tcp };
}

function normalizeLanguages(serverId: string, input: Record<string, RawSelectors>, configPath: string): LspLanguageRoute[] {
	const routes = Object.entries(input).map(([languageId, value]) => ({
		languageId,
		selectors: typeof value === "string" ? [value] : value,
	}));
	const selectorCount = routes.reduce((total, route) => total + route.selectors.length, 0);
	if (selectorCount > 64) throw new ConfigError(`LSP server "${serverId}" cannot define more than 64 file selectors`, { path: configPath });
	return routes;
}
