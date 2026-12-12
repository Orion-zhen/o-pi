import { expect, it } from "vitest";
import { configAt } from "../../../../src/gui/frontend/features/modules/module-draft.ts";
import { moduleConfigFields } from "../../../../src/gui/frontend/features/modules/module-schema.ts";
import { moduleGroups } from "../../../../src/gui/frontend/features/modules/module-fields.ts";
import { moduleConfigIds } from "../../../../src/gui/shared/config/modules.ts";
import { CONFIG_DEFINITIONS, configSchema, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";

it("模块设置展示的字段都有非空 schema 标题和随包默认值", () => {
	for (const id of moduleConfigIds) {
		const defaults = readDefaultJsoncConfigSync(CONFIG_DEFINITIONS[id]);
		const fields = moduleConfigFields(configSchema(CONFIG_DEFINITIONS[id]).schema);
		const paths = moduleGroups[id].flatMap((group) => [...group.fields, ...(group.disclosure?.fields ?? [])]).map((field) => field.path);
		for (const { value } of fields["websearch.primary_providers"]?.choices ?? []) {
			const prefix = `websearch.${value}.`;
			paths.push(...Object.keys(fields).filter((path) => path.startsWith(prefix) && path !== `${prefix}enabled`));
		}
		for (const path of paths) {
			expect(fields[path]?.title?.trim(), `${id}.${path}`).toBeTruthy();
			expect(configAt(defaults, path), `${id}.${path}`).toBeDefined();
		}
	}
});
