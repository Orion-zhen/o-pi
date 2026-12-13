import type { WebToolsConfig } from "../../../../src/harness/tools/web/config-types.ts";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/config/loader.ts";

export function defaultWebToolsConfig(): WebToolsConfig {
	return readDefaultJsoncConfigSync<WebToolsConfig>(CONFIG_DEFINITIONS.webTools);
}
