import { readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { useTestConfigs } from "../../helpers/lifecycle.ts";

const configFile = useTestConfigs();
let host: ReturnType<AppHost["createClient"]>;
beforeEach(() => { host = new AppHost().createClient(); });
afterEach(async () => { await host.host.dispose(); });

it("无会话时关闭网页图片，保留 JSONC 注释和模块默认值", async () => {
	const { global } = bindRequests(host);
	const id = "webTools";
	const initial = await global.query({ query: "moduleConfig", id });
	expect(initial).toMatchObject({ path: configFile("web-tools"), content: null });
	expect(initial.schema).toHaveProperty("properties.webfetch.properties.media.properties.mode");
	const content = '{\n // 不加载网页图片\n "webfetch": {"media": {"mode": "off"}}\n}\n';
	await global.dispatch({ action: "saveModuleConfig", id, original: initial.content, content });
	const saved = await global.query({ query: "moduleConfig", id });
	expect(saved.content).toBe(content);
	expect(saved.defaults).toEqual(initial.defaults);
});

it("可以修复损坏的模块配置，旧版本不能覆盖修复结果", async () => {
	const { global } = bindRequests(host);
	const id = "subagent";
	const file = configFile(id);
	await writeFile(file, "{broken");
	const { content: original } = await global.query({ query: "moduleConfig", id });
	expect(original).toBe("{broken");
	await global.dispatch({ action: "saveModuleConfig", id, original, content: "{}" });
	await expect(global.dispatch({ action: "saveModuleConfig", id, original, content: '{"max_concurrency":2}' })).rejects.toThrow("已被修改");
	expect(await readFile(file, "utf8")).toBe("{}");
});
