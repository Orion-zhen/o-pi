import { expect, it, vi } from "vitest";
import { button, click } from "./form-fixture.ts";
import { expectSaveEnabled, expectSourceBlocked, input, renderSettings, source } from "./settings-fixture.tsx";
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
	expect(document.querySelector('[aria-label="重置搜索引擎分组"]')).toBeTruthy();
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
	await click(`${kind}.json`);
	await input(content);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: kind === "mcp" ? "saveMcpConfig" : "saveModelServices", original, content });
	await input("");
	expectSourceBlocked();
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
	await click("表单");
	await click(sourceButton);
	expect(source().defaultValue).toBe(content);
});
