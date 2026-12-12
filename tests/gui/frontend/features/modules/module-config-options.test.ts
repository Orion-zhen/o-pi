import approvalSchema from "../../../../../agent/schemas/approval-gate.schema.json" with { type: "json" };
import webSchema from "../../../../../agent/schemas/web-tools.schema.json" with { type: "json" };
import { expect, it } from "vitest";
import { configAt } from "../../../../../src/harness/workspace/config/values.ts";
import { moduleConfigFields } from "../../../../../src/gui/frontend/features/modules/module-schema.ts";
import { moduleGroups } from "../../../../../src/gui/frontend/features/modules/module-fields.ts";
import { moduleConfigIds } from "../../../../../src/harness/runtime/presentation/config/modules.ts";
import { CONFIG_DEFINITIONS, configSchema, readDefaultJsoncConfigSync } from "../../../../../src/harness/workspace/config/loader.ts";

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

it("模块表单从随包 schema 读取选项和输入限制", () => {
	const web = moduleConfigFields(configSchema(CONFIG_DEFINITIONS.webTools).schema);
	const { webfetch, websearch } = webSchema.properties;
	const choicesOf = (items: { const: string; title: string }[]) => items.map(({ const: value, title: label }) => ({ value, label }));
	expect(web["webfetch.media.mode"]?.choices).toEqual(choicesOf(webfetch.properties.media.properties.mode.oneOf));
	for (const key of ["primary_providers", "auxiliary_providers"] as const) {
		const choices = choicesOf(websearch.properties[key].items.oneOf);
		expect(web[`websearch.${key}`]?.choices).toEqual(choices);
	}
	const { type, minimum, maximum } = websearch.properties.anysearch.properties.max_results;
	expect(web["websearch.anysearch.max_results"]).toMatchObject({ type, minimum, maximum });
	const approval = moduleConfigFields(configSchema(CONFIG_DEFINITIONS.approvalGate).schema);
	expect(approval["ui.non_interactive"]?.choices).toEqual(choicesOf(approvalSchema.properties.ui.properties.non_interactive.oneOf));
	expect(approval["tools.write.default_action"]).toMatchObject({
		title: approvalSchema.properties.tools.properties.write.properties.default_action.title,
		choices: choicesOf(approvalSchema.$defs.defaultAction.oneOf),
	});
});
