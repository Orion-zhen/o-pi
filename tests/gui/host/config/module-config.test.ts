import approvalSchema from "../../../../agent/schemas/approval-gate.schema.json" with { type: "json" };
import webSchema from "../../../../agent/schemas/web-tools.schema.json" with { type: "json" };
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "jsonc-parser";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { moduleConfigFields } from "../../../../src/gui/frontend/features/modules/module-schema.ts";
import { moduleConfigIds } from "../../../../src/gui/shared/config/modules.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-module-config-");
preserveEnv("PI_CODING_AGENT_DIR");
let host: ReturnType<GuiHost["createClient"]>;
beforeEach(() => {
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	host = new GuiHost().createClient();
});
afterEach(async () => { await host.host.dispose(); });

it.each(moduleConfigIds)("无会话时读取和保存 %s 全局覆盖，不改默认配置", async (id) => {
	const initial = await host.query({ query: "moduleConfig", id }, null);
	expect(initial.content).toBeNull();
	expect(parse(initial.defaults)).toEqual(readDefaultJsoncConfigSync(CONFIG_DEFINITIONS[id]));
	const content = "{\n // 保留用户注释\n}\n";
	await host.dispatch({ action: "saveModuleConfig", id, original: "", content }, null);
	expect(await readFile(initial.path, "utf8")).toBe(content);
	expect((await host.query({ query: "moduleConfig", id }, null)).defaults).toBe(initial.defaults);
});

it("模块表单从随包 schema 读取选项、默认值和输入限制", async () => {
	const web = moduleConfigFields((await host.query({ query: "moduleConfig", id: "webTools" }, null)).schema);
	const { webfetch, websearch } = webSchema.properties;
	const choicesOf = (items: { const: string; title: string }[]) => items.map(({ const: value, title: label }) => ({ value, label }));
	expect(web["webfetch.media.mode"]?.choices).toEqual(choicesOf(webfetch.properties.media.properties.mode.oneOf));
	for (const key of ["primary_providers", "auxiliary_providers"] as const) {
		const choices = choicesOf(websearch.properties[key].items.oneOf);
		expect(web[`websearch.${key}`]?.choices).toEqual(choices);
	}
	const { type, minimum, maximum, default: fallback } = websearch.properties.anysearch.properties.max_results;
	expect(web["websearch.anysearch.max_results"]).toMatchObject({ type, minimum, maximum, default: fallback });
	const approval = moduleConfigFields((await host.query({ query: "moduleConfig", id: "approvalGate" }, null)).schema);
	expect(approval["ui.non_interactive"]?.choices).toEqual(choicesOf(approvalSchema.properties.ui.properties.non_interactive.oneOf));
	expect(approval["tools.write.default_action"]).toMatchObject({
		title: approvalSchema.properties.tools.properties.write.properties.default_action.title,
		choices: choicesOf(approvalSchema.$defs.defaultAction.oneOf),
	});
});

it("可以关闭网页图片，保存后重新读取", async () => {
	const initial = await host.query({ query: "moduleConfig", id: "webTools" }, null);
	const content = JSON.stringify({ webfetch: { media: { mode: "off" } } });
	await host.dispatch({ action: "saveModuleConfig", id: "webTools", original: initial.content ?? "", content }, null);
	const saved = await host.query({ query: "moduleConfig", id: "webTools" }, null);
	expect(saved.content).toBe(content);
	expect(saved.defaults).toBe(initial.defaults);
});

it("拒绝旧版本覆盖，允许读取损坏配置后修复", async () => {
	const file = path.join(temp.path, "agent", "configs", "web-tools.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, "{broken");
	const { path: loadedPath, content: original } = await host.query({ query: "moduleConfig", id: "webTools" }, null);
	expect(loadedPath).toBe(file);
	expect(original).toBe("{broken");
	await host.dispatch({ action: "saveModuleConfig", id: "webTools", original: original ?? "", content: "{}" }, null);
	await expect(host.dispatch({ action: "saveModuleConfig", id: "webTools", original: original ?? "", content: '{"webfetch":{"media":{"mode":"off"}}}' }, null)).rejects.toThrow("已被修改");
	expect(await readFile(file, "utf8")).toBe("{}");
});

it.each(["", "{", '{"max_concurrency":0}'])("拒绝非法配置 %s", async (content) => {
	await expect(host.dispatch({ action: "saveModuleConfig", id: "subagent", original: "", content }, null)).rejects.toThrow();
	expect((await host.query({ query: "moduleConfig", id: "subagent" }, null)).content).toBeNull();
});

it("重置字段只删除覆盖，不写入默认值", async () => {
	await host.dispatch({ action: "saveModuleConfig", id: "subagent", original: "", content: '{"max_concurrency":4}' }, null);
	await host.dispatch({ action: "saveModuleConfig", id: "subagent", original: '{"max_concurrency":4}', content: '{}' }, null);
	const config = await host.query({ query: "moduleConfig", id: "subagent" }, null);
	expect(config.content).toBe('{}');
	expect(parse(config.defaults)).toEqual(readDefaultJsoncConfigSync(CONFIG_DEFINITIONS.subagent));
});
