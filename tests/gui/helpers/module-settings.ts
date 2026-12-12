import { moduleGroups } from "../../../src/gui/frontend/features/modules/module-fields.ts";
import { moduleConfigFields } from "../../../src/gui/frontend/features/modules/module-schema.ts";
import type { ModuleConfigId } from "../../../src/gui/shared/config/modules.ts";
import { CONFIG_DEFINITIONS, configSchema } from "../../../src/harness/workspace/config/loader.ts";

export function moduleField(id: ModuleConfigId, path: string) {
	const schema = moduleConfigFields(configSchema(CONFIG_DEFINITIONS[id]).schema)[path];
	if (!schema?.title) throw new Error(`缺少设置标题 ${id}.${path}`);
	const field = moduleGroups[id].flatMap(group => group.fields).find(field => field.path === path);
	const label = (value: string) => field?.optionLabels?.[value] ?? value;
	return { title: schema.title, options: schema.options, label };
}
