import { CONFIG_DEFINITIONS, configSchema, readDefaultJsoncConfigSync } from "../../../src/harness/config/loader.ts";
import type { WebToolsConfig } from "../../../src/harness/tools/web/config-types.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { moduleConfigIds } from "../../../src/protocol/config/modules.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-module-config-");
preserveEnv("PI_CODING_AGENT_DIR");
let host: ReturnType<AppHost["createClient"]>;
beforeEach(() => {
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	host = new AppHost().createClient();
});
afterEach(async () => { await host.host.dispose(); });

it.each(moduleConfigIds)("无会话时读取和保存 %s 全局覆盖，不改默认配置", async (id) => {
	const initial = await host.query({ query: "moduleConfig", id }, null);
	expect(initial.content).toBeNull();
	expect(initial.defaults).toEqual(readDefaultJsoncConfigSync(CONFIG_DEFINITIONS[id]));
	expect(initial.schema).toEqual(configSchema(CONFIG_DEFINITIONS[id]).schema);
	const content = "{\n // 保留用户注释\n}\n";
	await host.dispatch({ action: "saveModuleConfig", id, original: null, content }, null);
	expect(await readFile(initial.path, "utf8")).toBe(content);
	expect((await host.query({ query: "moduleConfig", id }, null)).defaults).toEqual(initial.defaults);
});

it("可以关闭网页图片，保存后重新读取", async () => {
	const initial = await host.query({ query: "moduleConfig", id: "webTools" }, null);
	const content = JSON.stringify({ webfetch: { media: { mode: "off" } } });
	await host.dispatch({ action: "saveModuleConfig", id: "webTools", original: initial.content, content }, null);
	const saved = await host.query({ query: "moduleConfig", id: "webTools" }, null);
	expect(saved.content).toBe(content);
	expect(saved.defaults).toEqual(initial.defaults);
});

it("保存前按生效配置检查搜索分组，允许所有引擎移到辅助组", async () => {
	const { websearch } = readDefaultJsoncConfigSync<WebToolsConfig>(CONFIG_DEFINITIONS.webTools);
	const { primary_providers, auxiliary_providers } = websearch;
	const save = (groups: object) => host.dispatch({ action: "saveModuleConfig", id: "webTools", original: null,
		content: JSON.stringify({ websearch: groups }) }, null);
	await expect(save({ primary_providers: [] })).rejects.toThrow("every provider exactly once");
	await expect(save({ auxiliary_providers: [...auxiliary_providers.slice(1), primary_providers[0]] })).rejects.toThrow("every provider exactly once");
	const groups = { primary_providers: [], auxiliary_providers: [...primary_providers, ...auxiliary_providers] };
	await save(groups);
	expect((await host.query({ query: "moduleConfig", id: "webTools" }, null)).content).toBe(JSON.stringify({ websearch: groups }));
});

it("域名冲突时保留原文件，修复后按原文保存", async () => {
	const save = (original: string | null, content: string) => host.dispatch({ action: "saveModuleConfig", id: "webTools", original, content }, null);
	const domains = (...exclude_domains: string[]) => JSON.stringify({ websearch: { include_domains: ["Example.org"], exclude_domains } });
	const original = domains();
	await save(null, original);
	await expect(save(original, domains("*.example.org"))).rejects.toThrow(/overlap/);
	const content = domains("*.example.net");
	await save(original, content);
	expect((await host.query({ query: "moduleConfig", id: "webTools" }, null)).content).toBe(content);
});

it("拒绝旧版本覆盖，允许读取损坏配置后修复", async () => {
	const file = path.join(temp.path, "agent", "configs", "web-tools.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, "{broken");
	const { path: loadedPath, content: original } = await host.query({ query: "moduleConfig", id: "webTools" }, null);
	expect(loadedPath).toBe(file);
	expect(original).toBe("{broken");
	await host.dispatch({ action: "saveModuleConfig", id: "webTools", original, content: "{}" }, null);
	await expect(host.dispatch({ action: "saveModuleConfig", id: "webTools", original, content: '{"webfetch":{"media":{"mode":"off"}}}' }, null)).rejects.toThrow("已被修改");
	expect(await readFile(file, "utf8")).toBe("{}");
});

it.each(["", "{", "[]", '{"max_concurrency":0}'])("拒绝非法配置 %s", async (content) => {
	await expect(host.dispatch({ action: "saveModuleConfig", id: "subagent", original: null, content }, null)).rejects.toThrow();
	expect((await host.query({ query: "moduleConfig", id: "subagent" }, null)).content).toBeNull();
});

it("重置字段只删除覆盖，不写入默认值", async () => {
	await host.dispatch({ action: "saveModuleConfig", id: "subagent", original: null, content: '{"max_concurrency":4}' }, null);
	await host.dispatch({ action: "saveModuleConfig", id: "subagent", original: '{"max_concurrency":4}', content: '{}' }, null);
	const config = await host.query({ query: "moduleConfig", id: "subagent" }, null);
	expect(config.content).toBe('{}');
	expect(config.defaults).toEqual(readDefaultJsoncConfigSync(CONFIG_DEFINITIONS.subagent));
});
