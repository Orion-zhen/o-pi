import { parseModuleObject, validateModuleOverrides } from "../../shared/config/module-jsonc.ts";
import { mergeConfigValues } from "../../../harness/workspace/config/values.ts";
import { CONFIG_DEFINITIONS, configSchema, readDefaultJsoncConfigSync, userAgentConfigPath } from "../../../harness/workspace/config/loader.ts";
import { readConfigText, replaceConfigFile } from "../../../harness/workspace/config/file.ts";
import type { ModuleConfigId, ModuleConfigDocument } from "../../shared/config/modules.ts";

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
	const parsed = parseModuleObject(content);
	if (parsed.state === "invalid") throw new Error(parsed.error);
	const { validator } = configSchema(definition);
	const { error } = validateModuleOverrides(id, validator, parsed.value, () => mergeConfigValues(readDefaultJsoncConfigSync(definition), parsed.value));
	if (error) throw new Error(error);
	await replaceConfigFile(userAgentConfigPath(definition), original, content);
}
