import { onTestFinished, vi } from "vitest";
import * as configModule from "../../../../src/harness/tools/web/config.ts";
import type { WebToolsConfig } from "../../../../src/harness/tools/web/config-types.ts";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/config/loader.ts";

export function defaultWebToolsConfig(): WebToolsConfig {
	return readDefaultJsoncConfigSync<WebToolsConfig>(CONFIG_DEFINITIONS.webTools);
}

export function mockWebToolsConfig() {
	const config = defaultWebToolsConfig();
	const load = vi.spyOn(configModule, "loadWebToolsConfig").mockImplementation(async () => structuredClone(config));
	onTestFinished(() => load.mockRestore());
	return config;
}
