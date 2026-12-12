import { readFile } from "node:fs/promises";
import { parseModuleObject } from "../../shared/config/module-jsonc.ts";
import {
	CONFIG_DEFINITIONS, configSchema,
	userAgentConfigPath,
} from "../../../harness/workspace/config/loader.ts";
import { defaultAgentConfigPath } from "../../../harness/platform/installation.ts";
import { readConfigText, replaceConfigFile } from "../../../harness/workspace/config/file.ts";
import { type ModuleConfigId, type ModuleConfigDocument } from "../../shared/config/modules.ts";

function paths(id: ModuleConfigId) {
	const definition = CONFIG_DEFINITIONS[id];
	return {
		user: userAgentConfigPath(definition),
		defaults: defaultAgentConfigPath(definition.fileName),
	};
}

export async function readModuleConfig(id: ModuleConfigId): Promise<ModuleConfigDocument> {
	const locations = paths(id);
	const { schema } = configSchema(CONFIG_DEFINITIONS[id]);
	const defaults = await readFile(locations.defaults, "utf8");
	return {
		path: locations.user, content: await readConfigText(locations.user), defaults, schema,
	};
}

export async function saveModuleConfig(id: ModuleConfigId, original: string, content: string): Promise<void> {
	const value = parseModuleObject(content);
	const { validator } = configSchema(CONFIG_DEFINITIONS[id]);
	if (!validator.check(value)) throw new Error(`配置不符合 schema: ${JSON.stringify(validator.errors(value))}`);
	await replaceConfigFile(paths(id).user, original, content);
}
