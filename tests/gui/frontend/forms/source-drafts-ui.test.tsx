import { expect, it, vi } from "vitest";
import { button, click, named } from "./form-fixture.ts";
import { expectSaveEnabled, expectSourceBlocked, input, renderSettings, saveConfig, source } from "./settings-fixture.tsx";
import { mcpForm, renderModule } from "./config-fixture.tsx";
import { renderServices } from "../features/models/services/model-services-fixture.tsx";
import type { ConfigCommand } from "../../../../src/gui/frontend/connection/connection.ts";

async function renderFile(kind: "module" | "mcp" | "models", original: string | null) {
	if (kind === "module") return renderModule("autoTitle", original);
	if (kind === "models") return renderServices(original);
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await renderSettings(mcpForm(original, send));
	return send;
}

it.each([null, ""])("模块文件内容为 %j 时，只为缺失文件初始化空覆盖，编辑中删空不能保存", async (original) => {
	const send = await renderModule("autoTitle", original);
	await click("auto-title.jsonc");
	expect(source().defaultValue).toBe(original === null ? "{}\n" : "");
	await input('{"max_messages":3}');
	await input("");
	expectSourceBlocked();
	await input("{}");
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveModuleConfig", id: "autoTitle", original, content: "{}" });
});

it("搜索分组遗漏引擎时仍能在表单恢复默认，源码中再次遗漏则不能保存", async () => {
	const original = '{"websearch":{"primary_providers":[],"default_results":3}}';
	const send = await renderModule("webTools", original);
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("搜索引擎分组无效");
	await click(button("重置搜索引擎分组"));
	expect(document.querySelector('[role="alert"]')).toBeNull();
	await click("保存");
	await click("web-tools.jsonc");
	const content = source().defaultValue;
	expect(JSON.parse(content)).toEqual({ websearch: { default_results: 3 } });
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveModuleConfig", id: "webTools", original, content });
	await input(original);
	expectSaveEnabled(false);
	await click("表单");
	expect(button("重置搜索引擎分组")?.disabled).toBe(false);
});

it.each([
	["mcp", null, "{}", '{"mcpServers":{}}'], ["mcp", "", "", '{"mcpServers":{}}'],
	["models", null, '{\n\t"providers": {}\n}\n', '{"providers":{}}'], ["models", "", "", '{"providers":{}}'],
] as const)("%s 区分缺失与零字节原文 %j，切换视图不触发保存", async (kind, original, sourceText, content) => {
	const send = await renderFile(kind, original);
	await click(`${kind}.json`);
	expect(source().defaultValue).toBe(sourceText);
	await click("表单");
	expectSaveEnabled(false);
	expect(document.querySelector('[role="alert"]')).toBeNull();
	await click(`${kind}.json`);
	await input(content);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: kind === "mcp" ? "saveMcpConfig" : "saveModelServices", original, content });
	await input("");
	expectSourceBlocked();
});

it.each(["[]", '{"mcpServers":true}'])("MCP 文件结构损坏时保留原文 %s，只能在源码中修复", async original => {
	await renderFile("mcp", original);
	expect(source().defaultValue).toBe(original);
	expectSourceBlocked();
});

it("MCP 修复损坏的源码后再编辑表单，第二次保存以修复后的原文为基准", async () => {
	const send = await renderFile("mcp", "{");
	expectSourceBlocked();
	const content = '{ "mcpServers": { "local": { "command": "node" } } }\n';
	await input(content);
	expect(await saveConfig(send, "saveMcpConfig")).toEqual({ original: "{", content });
	await click("表单");
	await click(button("local"));
	const saved = await saveConfig(send, "saveMcpConfig", 1);
	expect(saved.original).toBe(content);
	expect(JSON.parse(saved.content)).toEqual({ mcpServers: { local: { command: "node", enabled: false } } });
	await click("mcp.json");
	expect(source().defaultValue).toBe(saved.content);
});

it("MCP 未填命令可以切换源码修复，重复的环境变量不能切换或保存", async () => {
	const send = await renderFile("mcp", "{}");
	await click("添加服务");
	expectSaveEnabled(false);
	await click("mcp.json");
	expect(JSON.parse(source().defaultValue)).toEqual({ mcpServers: { "new-server": { command: "" } } });
	const content = '{ "mcpServers": { "local": { "command": "node" } } }';
	await input(content);
	await click("表单");
	await click(button("编辑 local"));
	await click("添加环境变量");
	expectSaveEnabled(false);
	expect(named("mcp.json")?.disabled).toBe(false);
	await click("添加环境变量");
	expectSaveEnabled(false);
	expect(named("mcp.json")?.disabled).toBe(true);
	await click(button("复制服务 local"));
	expect(document.querySelector('[aria-label="MCP 服务 local-copy"] [aria-label="环境变量名称 2"]')).not.toBeNull();
	await click(button("删除服务 local-copy"));
	await click(button("确认删除服务 local-copy"));
	await click(button("编辑 local"));
	await click(button("删除环境变量 2"));
	await click(button("删除环境变量 1"));
	expectSaveEnabled(true);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveMcpConfig", original: "{}", content });
});

it.each([
	["module", "auto-title.jsonc", "{}\n", "saveModuleConfig"],
	["mcp", "mcp.json", '{"mcpServers":{"one":{"command":"node","enabled":false}}}', "saveMcpConfig"],
	["models", "models.json", '{"providers":{"local":{"api":"openai-completions"}}}', "saveModelServices"],
] as const)("%s 源码跨视图、保存与放弃保留精确原文", async (kind, sourceButton, original, action) => {
	const send = await renderFile(kind, original);
	await click(sourceButton);
	expect(source().defaultValue).toBe(original);
	const content = `\n${original}\n`;
	await input(content);
	await click("表单");
	await click(sourceButton);
	expect(source().defaultValue).toBe(content);
	await input(original);
	expectSaveEnabled(false);
	await input(content);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action, original, content }));
	expectSaveEnabled(false);
	await input(original);
	expectSaveEnabled(true);
	await click("放弃");
	expect(source().defaultValue).toBe(content);
	expectSaveEnabled(false);
});
