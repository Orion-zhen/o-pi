import path from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { CONFIG_DEFINITIONS, mergeConfigLayers } from "../../config/loader.ts";
import { ConfigCache } from "../../config/cache.ts";
import type { WebToolsConfig } from "./config-types.ts";
import { resolveWebToolsConfig } from "./config-validation.ts";

const configCache = new ConfigCache(CONFIG_DEFINITIONS.webTools, layers => resolveWebToolsConfig(mergeConfigLayers<WebToolsConfig>(layers)));

/** 读取 Web 工具 JSONC 配置；配置错误直接失败，避免凭据或网络策略静默降级。 */
export function loadWebToolsConfig(): Promise<WebToolsConfig> {
	return configCache.load();
}

export function defaultCookiePath(): string {
	return path.join(getAgentDir(), "cookies.txt");
}
