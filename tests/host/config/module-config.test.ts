import { readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { useTestConfigs } from "../../helpers/lifecycle.ts";

const configFile = useTestConfigs();
let host: ReturnType<AppHost["createClient"]>;
beforeEach(() => { host = new AppHost().createClient(); });
afterEach(async () => { await host.host.dispose(); });

it("无会话时关闭网页图片，保留 JSONC 注释和模块默认值", async () => {
	const id = "webTools";
	const initial = await host.query({ query: "moduleConfig", id }, null);
	expect(initial).toMatchObject({ path: configFile("web-tools"), content: null });
	expect(initial.schema).toHaveProperty("properties.webfetch.properties.media.properties.mode");
	const content = '{\n // 不加载网页图片\n "webfetch": {"media": {"mode": "off"}}\n}\n';
	await host.dispatch({ action: "saveModuleConfig", id, original: initial.content, content }, null);
	const saved = await host.query({ query: "moduleConfig", id }, null);
	expect(saved.content).toBe(content);
	expect(saved.defaults).toEqual(initial.defaults);
});

it("可以修复损坏的模块配置，旧版本不能覆盖修复结果", async () => {
	const id = "subagent";
	const file = configFile(id);
	await writeFile(file, "{broken");
	const { content: original } = await host.query({ query: "moduleConfig", id }, null);
	expect(original).toBe("{broken");
	await host.dispatch({ action: "saveModuleConfig", id, original, content: "{}" }, null);
	await expect(host.dispatch({ action: "saveModuleConfig", id, original, content: '{"max_concurrency":2}' }, null)).rejects.toThrow("已被修改");
	expect(await readFile(file, "utf8")).toBe("{}");
});
