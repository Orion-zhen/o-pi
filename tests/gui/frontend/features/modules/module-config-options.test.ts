import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { ModuleSettings } from "../../../../../src/gui/frontend/features/modules/module-settings.tsx";
import { moduleConfigIds, type ModuleConfigDocument } from "../../../../../src/protocol/config/modules.ts";
import { CONFIG_DEFINITIONS, configSchema, readDefaultJsoncConfigSync } from "../../../../../src/harness/config/loader.ts";
import webSchema from "../../../../../configs/schemas/web-tools.schema.json" with { type: "json" };
import { button, click, named } from "../../forms/form-fixture.ts";
import { expectSaveEnabled, renderSettings } from "../../forms/settings-fixture.tsx";

it("全局配置缺失时各模块和搜索引擎详情都能按随包默认值打开", async () => {
	for (const id of moduleConfigIds) {
		const definition = CONFIG_DEFINITIONS[id];
		const config: ModuleConfigDocument = {
			path: definition.fileName, content: null, defaults: readDefaultJsoncConfigSync(definition), schema: configSchema(definition).schema,
		};
		const query = vi.fn().mockResolvedValue(config);
		await renderSettings(createElement(ModuleSettings, {
			key: id, id, title: definition.label, send: vi.fn(), disabled: false, models: [], currentModel: null, tools: [],
			query: request => request.query === "moduleConfig" ? query(request) : Promise.resolve(true),
		}));
		expect(named(definition.fileName)?.disabled, id).toBe(false);
		if (id === "webTools") {
			for (const { title } of webSchema.properties.websearch.properties.primary_providers.items.oneOf) await click(button(`编辑 ${title}`));
		}
		expect(document.querySelector('[role="alert"]')?.textContent, id).toBeUndefined();
		expectSaveEnabled(false);
	}
});
