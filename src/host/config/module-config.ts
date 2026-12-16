import { mergeConfigValues } from "../../harness/config/values.ts";
import { CONFIG_DEFINITIONS, configSchema, parseConfigOverlay, readDefaultJsoncConfigSync, userAgentConfigPath } from "../../harness/config/loader.ts";
import { readConfigText, replaceConfigFile } from "../../harness/config/file.ts";
import type { WebToolsConfig } from "../../harness/tools/web/config-types.ts";
import { resolveWebToolsConfig } from "../../harness/tools/web/config-validation.ts";
import type { ModuleConfigId, ModuleConfigDocument } from "../../protocol/config/modules.ts";

export async function readModuleConfig(id: ModuleConfigId): Promise<ModuleConfigDocument> {
	const definition = CONFIG_DEFINITIONS[id];
	const path = userAgentConfigPath(definition);
	return {
		path, content: await readConfigText(path),
		defaults: readDefaultJsoncConfigSync(definition), schema: configSchema(definition).schema,
	};
}

export async function saveModuleConfig(id: ModuleConfigId, original: string | null, content: string): Promise<void> {
	const definition = CONFIG_DEFINITIONS[id];
	const path = userAgentConfigPath(definition);
	const overrides = parseConfigOverlay(definition, "user", path, content);
	if (id === "webTools") {
		resolveWebToolsConfig(mergeConfigValues(readDefaultJsoncConfigSync(definition), overrides) as WebToolsConfig);
	}
	await replaceConfigFile(path, original, content);
}
