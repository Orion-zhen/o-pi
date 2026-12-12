import { getApiProviders } from "@earendil-works/pi-ai/compat";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";
import autoTitleSchema from "../../../../agent/schemas/auto-title.schema.json" with { type: "json" };
import webToolsSchema from "../../../../agent/schemas/web-tools.schema.json" with { type: "json" };
import { act, type ComponentProps, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { McpSettings } from "../../../../src/gui/frontend/features/mcp/mcp-settings.tsx";
import { ModuleSettings } from "../../../../src/gui/frontend/features/modules/module-settings.tsx";
import { ModelServicesSettings } from "../../../../src/gui/frontend/features/models/services/model-services-settings.tsx";
import { modelsConfigSchema } from "../../../../src/harness/models/config/schema.ts";
import type { SourceEditor } from "../../../../src/gui/frontend/forms/source-editor.tsx";
import { SettingsStateContext, useSettingsCoordinator } from "../../../../src/gui/frontend/forms/drafts.tsx";
import { SettingsActions } from "../../../../src/gui/frontend/forms/settings-controls.tsx";
import { TooltipProvider } from "../../../../src/gui/frontend/ui/tooltip.tsx";
import type { ConfigCommand } from "../../../../src/gui/frontend/connection/connection.ts";
import { useReactFixture } from "../../helpers/react-fixture.ts";

vi.mock("../../../../src/gui/frontend/forms/source-editor.tsx", () => ({
	SourceEditor: ({ label, value, disabled, onChange }: ComponentProps<typeof SourceEditor>) =>
		<textarea aria-label={label} value={value} disabled={disabled} onInput={(event) => onChange(event.currentTarget.value)} />,
}));
const render = useReactFixture();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
});
const defaults = readDefaultJsoncConfigSync(CONFIG_DEFINITIONS.autoTitle);
function View({ children }: { children: ReactNode }) {
	const state = useSettingsCoordinator();
	return <TooltipProvider><SettingsStateContext value={state}>{children}
		<SettingsActions count={state.dirtyPages.size} saving={state.saving} blocked={state.blocked} disabled={false}
			error={state.error} status={state.status} save={state.save} discard={state.discard} />
	</SettingsStateContext></TooltipProvider>;
}
const named = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent === text);
const source = () => document.querySelector<HTMLTextAreaElement>("textarea");
async function click(text: string) {
	const button = named(text);
	expect(button).toBeTruthy();
	await act(async () => button?.click());
}
async function input(content: string) {
	const element = source();
	if (!element) throw new Error("缺少源码编辑器");
	await act(async () => { element.value = content; element.dispatchEvent(new window.Event("input", { bubbles: true })); });
}

it.each([null, ""])("模块文件内容为 %j 时，只为缺失文件初始化空覆盖，编辑中删空不能保存", async (original) => {
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings send={send} disabled={false} id="autoTitle" title="自动标题" models={[]} currentModel={null}
		query={vi.fn().mockResolvedValue({ path: "auto-title.jsonc", content: original, defaults, schema: autoTitleSchema })} /></View>);
	await click("auto-title.jsonc");
	expect(source()?.defaultValue).toBe(original === null ? "{}\n" : "");
	await input('{"max_messages":3}');
	await input("");
	expect(named("保存")?.disabled).toBe(true);
	expect(named("表单")?.disabled).toBe(true);
	await input("{}");
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveModuleConfig", id: "autoTitle", original, content: "{}" });
});

it("搜索分组遗漏引擎时仍能在表单恢复默认，源码中再次遗漏则不能保存", async () => {
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const original = '{"websearch":{"primary_providers":[],"default_results":3}}';
	const config = { path: "web-tools.jsonc", content: original, defaults: readDefaultJsoncConfigSync(CONFIG_DEFINITIONS.webTools), schema: webToolsSchema };
	await render(<View><ModuleSettings send={send} disabled={false} id="webTools" title="网络" models={[]} currentModel={null}
		query={vi.fn().mockResolvedValue(config)} /></View>);
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("搜索引擎分组无效");
	const reset = document.querySelector<HTMLButtonElement>('[aria-label="重置搜索引擎分组"]');
	expect(reset).toBeTruthy();
	await act(async () => reset?.click());
	expect(document.querySelector('[role="alert"]')).toBeNull();
	await click("保存");
	await click("web-tools.jsonc");
	const content = source()?.defaultValue;
	expect(JSON.parse(content ?? "")).toEqual({ websearch: { default_results: 3 } });
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveModuleConfig", id: "webTools", original, content });
	await input(original);
	expect(named("保存")?.disabled).toBe(true);
	await click("表单");
	expect(document.querySelector('[aria-label="重置搜索引擎分组"]')).toBeTruthy();
});

it.each([
	["mcp", null, "{}", '{"mcpServers":{}}'], ["mcp", "", "", '{"mcpServers":{}}'],
	["models", null, '{\n\t"providers": {}\n}\n', '{"providers":{}}'], ["models", "", "", '{"providers":{}}'],
] as const)("%s 区分缺失与零字节原文 %j，切换视图不触发保存", async (kind, original, sourceText, content) => {
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View>{kind === "mcp" ? <McpSettings send={send} disabled={false}
		query={vi.fn().mockResolvedValue({ path: "mcp.json", content: original })} />
		: <ModelServicesSettings send={send} disabled={false} session={null}
			globalQuery={vi.fn().mockResolvedValue({ path: "models.json", content: original, schema: modelsConfigSchema, apis: [] })} />}</View>);
	await click(`${kind}.json`);
	expect(source()?.defaultValue).toBe(sourceText);
	await click("表单");
	expect(named("保存")?.disabled).toBe(true);
	await click(`${kind}.json`);
	await input(content);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: kind === "mcp" ? "saveMcpConfig" : "saveModelServices", original, content });
	await input("");
	expect(named("保存")?.disabled).toBe(true);
	expect(named("表单")?.disabled).toBe(true);
});

it.each([
	["module", "auto-title.jsonc", "{}\n", "saveModuleConfig"],
	["mcp", "mcp.json", '{"mcpServers":{"one":{"command":"node","enabled":false}}}', "saveMcpConfig"],
	["models", "models.json", '{"providers":{"local":{"api":"openai-completions"}}}', "saveModelServices"],
] as const)("%s 源码跨视图、保存与放弃保留精确原文", async (kind, sourceButton, original, action) => {
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const props = { send, disabled: false };
	const component = kind === "module" ? <ModuleSettings {...props} id="autoTitle" title="自动标题" models={[]} currentModel={null}
		query={vi.fn().mockResolvedValue({ path: "auto-title.jsonc", content: original, defaults, schema: autoTitleSchema })} />
		: kind === "mcp" ? <McpSettings {...props} query={vi.fn().mockResolvedValue({ path: "mcp.json", content: original })} />
		: <ModelServicesSettings {...props} session={null} globalQuery={vi.fn().mockResolvedValue({ path: "models.json", content: original, schema: modelsConfigSchema, apis: getApiProviders().map(({ api }) => api) })} />;
	await render(<View>{component}</View>);
	await click(sourceButton);
	expect(source()?.defaultValue).toBe(original);
	const content = `\n${original}\n`;
	await input(content);
	await click("表单");
	await click(sourceButton);
	expect(source()?.defaultValue).toBe(content);
	await input(original);
	expect(named("保存")?.disabled).toBe(true);
	await input(content);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action, original, content }));
	expect(named("保存")?.disabled).toBe(true);
	await input(original);
	expect(named("保存")?.disabled).toBe(false);
	await click("放弃");
	expect(source()?.defaultValue).toBe(content);
	expect(named("保存")?.disabled).toBe(true);
	await click("表单");
	await click(sourceButton);
	expect(source()?.defaultValue).toBe(content);
});
