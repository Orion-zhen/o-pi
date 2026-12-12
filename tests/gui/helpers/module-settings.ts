import { moduleConfigFields } from "../../../src/gui/frontend/features/modules/module-schema.ts";
import type { ModuleConfigId } from "../../../src/harness/runtime/presentation/config/modules.ts";
import { CONFIG_DEFINITIONS, configSchema } from "../../../src/harness/workspace/config/loader.ts";

export function moduleField(id: ModuleConfigId, path: string) {
	const schema = moduleConfigFields(configSchema(CONFIG_DEFINITIONS[id]).schema)[path];
	if (!schema?.title) throw new Error(`缺少设置标题 ${id}.${path}`);
	return { title: schema.title, choices: schema.choices };
}
