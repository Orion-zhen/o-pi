import { readPreferenceSource } from "../../../../src/harness/runtime/presentation/config/gui-validation.ts";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";
import type { AutoTitleConfig } from "../../../../src/harness/session/auto-title/config.ts";
import type { ModelPreferences, Notices } from "../../../../src/harness/session/settings/types.ts";
import type { ApprovalGateConfig } from "../../../../src/harness/tools/approval/types.ts";
import approvalGateSchema from "../../../../agent/schemas/approval-gate.schema.json" with { type: "json" };
import type { ModelInfo } from "../../../../src/harness/runtime/presentation/protocol/state.ts";
import guiSchema from "../../../../agent/schemas/gui.schema.json" with { type: "json" };
import modelSchema from "../../../../agent/schemas/model.schema.json" with { type: "json" };
import subagentSchema from "../../../../agent/schemas/subagent.schema.json" with { type: "json" };
import autoTitleSchema from "../../../../agent/schemas/auto-title.schema.json" with { type: "json" };
import noticesSchema from "../../../../agent/schemas/notices.schema.json" with { type: "json" };
import webToolsSchema from "../../../../agent/schemas/web-tools.schema.json" with { type: "json" };
import { parse } from "jsonc-parser";
import { act, useState, type ComponentProps, type ReactNode } from "react";
import type { SourceEditor } from "../../../../src/gui/frontend/forms/source-editor.tsx";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../../../src/gui/frontend/ui/tooltip.tsx";
import { SettingsStateContext, useSettingsCoordinator } from "../../../../src/gui/frontend/forms/drafts.tsx";
import { SettingsActions } from "../../../../src/gui/frontend/forms/settings-controls.tsx";
import { McpSettings } from "../../../../src/gui/frontend/features/mcp/mcp-settings.tsx";
import { ModuleSettings } from "../../../../src/gui/frontend/features/modules/module-settings.tsx";
import type { GuiSettings } from "../../../../src/gui/frontend/features/preferences/gui-settings.tsx";
import { GuiSettingsProvider } from "../../../../src/gui/frontend/features/preferences/gui-settings-state.tsx";
import { readGuiDefaults } from "../../../../src/harness/runtime/host/config/preferences.ts";
import { editPreference, type ReadyGuiConfig } from "../../../../src/gui/frontend/features/preferences/gui-settings-draft.ts";
import type { GuiConfigDocument } from "../../../../src/harness/runtime/presentation/config/preferences.ts";
import type { GlobalQuery, Query } from "../../../../src/harness/runtime/presentation/protocol/queries.ts";
import type { ConfigCommand } from "../../../../src/gui/frontend/connection/connection.ts";
import { useReactFixture } from "../../helpers/react-fixture.ts";

vi.mock("../../../../src/gui/frontend/forms/source-editor.tsx", () => ({
	SourceEditor: ({ label, value, disabled, onChange }: ComponentProps<typeof SourceEditor>) =>
		<textarea aria-label={label} value={value} disabled={disabled} onInput={(event) => onChange(event.currentTarget.value)} />,
}));

const render = useReactFixture();
const autoTitle = readDefaultJsoncConfigSync<AutoTitleConfig & Record<string, unknown>>(CONFIG_DEFINITIONS.autoTitle);
const autoFields = autoTitleSchema.properties;
const autoToggle = autoFields.enabled.title;
const approvalDefaults = readDefaultJsoncConfigSync<ApprovalGateConfig>(CONFIG_DEFINITIONS.approvalGate);
const reviewFields = approvalGateSchema.properties.ai_review.properties;
let Preferences: typeof GuiSettings;
beforeEach(async () => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	vi.stubGlobal("MutationObserver", window.MutationObserver);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
	Preferences = (await import("../../../../src/gui/frontend/features/preferences/gui-settings.tsx")).GuiSettings;
});
function View({ children }: { children: ReactNode }) {
	const state = useSettingsCoordinator();
	return <TooltipProvider><SettingsStateContext value={state}>{children}
		<output aria-label="未保存页面" data-dirty={state.dirty}>{[...state.dirtyPages].sort().join(",")}</output>
		<SettingsActions count={state.dirtyPages.size} saving={state.saving} blocked={state.blocked} disabled={false}
			error={state.error} status={state.status} save={state.save} discard={state.discard} />
	</SettingsStateContext></TooltipProvider>;
}
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const visible = (label: string) => { const element = button(label); return element !== null && element.closest('[aria-hidden="true"]') === null; };
const named = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent === text);
async function click(element: HTMLButtonElement | undefined | null) {
	expect(element).toBeTruthy();
	await act(async () => element?.click());
}
function expectDirty(dirty: boolean) {
	for (const label of ["保存", "放弃"]) expect(named(label)?.disabled, label).toBe(!dirty);
	expect(document.querySelector('output[aria-label="未保存页面"]')?.getAttribute("data-dirty")).toBe(String(dirty));
}

it("模块开关改回初始值后无需保存，默认值隐藏重置", async () => {
	const content = "{}";
	const query = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "auto-title.jsonc", content,
		defaults: autoTitle, schema: autoTitleSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="autoTitle" title="自动标题" query={query as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	expectDirty(false);
	expect(button(`重置${autoToggle}`)).toBeNull();
	await click(button(autoToggle));
	expectDirty(true);
	expect(button(`重置${autoToggle}`)).not.toBeNull();
	await click(button(autoToggle));
	expectDirty(false);
	expect(send).not.toHaveBeenCalled();
	await click(named("auto-title.jsonc"));
	expect(document.querySelector<HTMLTextAreaElement>("textarea")?.defaultValue).toBe(content);
});

it("正文消息上限显示随包默认值，自动命名关闭时仍可配置并保存", async () => {
	const query = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "auto-title.jsonc", content: '{"enabled":false}',
		defaults: autoTitle, schema: autoTitleSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="autoTitle" title="自动标题" query={query as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	const limit = () => document.querySelector<HTMLInputElement>(`input[aria-label="${autoFields.max_messages.title}"]`);
	expect(limit()?.value).toBe(String(autoTitle.max_messages));
	expect(limit()?.getAttribute("type")).toBe("number");
	expect(limit()?.getAttribute("min")).toBe(String(autoFields.max_messages.minimum));
	expect(limit()?.getAttribute("step")).toBe("1");
	expect(limit()?.disabled).toBe(false);
	expect(button(autoFields.model.title)?.disabled).toBe(false);
	await click(named("auto-title.jsonc"));
	const source = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="autoTitle 全局 JSONC"]');
	if (!source) throw new Error("缺少配置源码编辑器");
	const max_messages = autoTitle.max_messages === 3 ? 4 : 3;
	await act(async () => { source.value = JSON.stringify({ enabled: false, max_messages }); source.dispatchEvent(new window.Event("input", { bubbles: true })); });
	await click(named("表单"));
	expect(limit()?.value).toBe(String(max_messages));
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存模块配置");
	expect(parse(action.content)).toEqual({ enabled: false, max_messages });
});

it("切换 Pi SDK 更新检查和用量提示，保存时保留自定义费用阈值", async () => {
	const defaults = readDefaultJsoncConfigSync<Notices>(CONFIG_DEFINITIONS.notices);
	const content = '{"thresholds":{"cache_miss_cost_usd":0.025}}';
	const query = vi.fn().mockResolvedValue({ path: "notices.jsonc", content, defaults, schema: noticesSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="notices" title="消息通知" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	const changes: Partial<Notices> = {};
	for (const key of ["pi_sdk_update", "cache_misses", "cache_warming", "compaction_costs"] as const) {
		const toggle = button(noticesSchema.properties[key].title);
		expect(toggle?.getAttribute("aria-checked")).toBe(String(defaults[key]));
		await click(toggle);
		changes[key] = !defaults[key];
	}
	await click(named("提示阈值"));
	const label = noticesSchema.properties.thresholds.properties.cache_miss_cost_usd.title;
	const cost = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
	expect(cost?.getAttribute("aria-description")).toBe("$");
	expect(cost?.nextElementSibling?.textContent).toBe("$");
	expect(cost?.value).toBe("0.025");
	expect(cost?.getAttribute("step")).toBe("any");
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存用量提示");
	expect(parse(action.content)).toEqual({ ...changes, thresholds: { cache_miss_cost_usd: 0.025 } });
});

it("模型偏好表单不展示新会话选项，切换重试时保留聊天界面保存的模型配置", async () => {
	const defaults = readDefaultJsoncConfigSync<ModelPreferences>(CONFIG_DEFINITIONS.model);
	const preferences = { default_provider: "local", default_model: "mini", default_thinking_level: "high", enabled_models: ["local/mini"] };
	const query = vi.fn().mockResolvedValue({ path: "model.jsonc", content: JSON.stringify(preferences), defaults, schema: modelSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="model" title="模型偏好" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	const fields = modelSchema.properties;
	for (const label of ["新建会话", fields.default_model.title, fields.default_thinking_level.title, fields.enabled_models.title])
		expect(document.body.textContent).not.toContain(label);
	await click(button(fields.retry.properties.enabled.title));
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存模型配置");
	expect(parse(action.content)).toEqual({ ...preferences, retry: { enabled: !defaults.retry.enabled } });
});

it("子代理的默认思考等级可独立重置，不改动默认模型", async () => {
	const defaults = readDefaultJsoncConfigSync<{ default_model: string | null; default_thinking_level: string | null }>(CONFIG_DEFINITIONS.subagent);
	const model = subagentSchema.properties.default_model.title;
	const thinking = subagentSchema.properties.default_thinking_level.title;
	const default_model = defaults.default_model === "local/worker" ? "local/other" : "local/worker";
	const default_thinking_level = defaults.default_thinking_level === "high" ? "low" : "high";
	const content = JSON.stringify({ default_model, default_thinking_level });
	const query = vi.fn().mockResolvedValue({ path: "subagent.jsonc", content, defaults, schema: subagentSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="subagent" title="子代理" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	expect(button(thinking)?.textContent).toBe(default_thinking_level);
	await click(button(`重置${thinking}`));
	expect(button(thinking)?.textContent).toBe(defaults.default_thinking_level ?? "使用当前思考等级");
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存子代理配置");
	expect(parse(action.content)).toEqual({ default_model });
	await click(button(`重置${model}`));
	expect(button(model)?.textContent).toBe(defaults.default_model ?? "使用当前模型");
});

it("调整搜索顺序、分组和启用状态后保存网络配置", async () => {
	const defaults = readDefaultJsoncConfigSync(CONFIG_DEFINITIONS.webTools);
	const websearch = { primary_providers: ["brave_api", "exa_api", "tavily"], auxiliary_providers: ["exa_mcp", "tinyfish", "anysearch"] };
	const query = vi.fn().mockResolvedValue({ path: "web-tools.jsonc", content: JSON.stringify({ websearch }), defaults, schema: webToolsSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="webTools" title="网络访问" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	expect(button("上移 Brave")?.disabled).toBe(true);
	await click(button("上移 Exa"));
	await click(button("设为辅助引擎 Tavily"));
	expect(button("设为主引擎 Tavily")).not.toBeNull();
	await click(button("Brave"));
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存网络配置");
	expect(parse(action.content)).toEqual({ websearch: {
		primary_providers: ["exa_api", "brave_api"], auxiliary_providers: [...websearch.auxiliary_providers, "tavily"], brave_api: { enabled: false },
	} });
});

it("审批选项按 schema 顺序显示标题，保存原值", async () => {
	const field = approvalGateSchema.properties.ui.properties.non_interactive;
	const query = vi.fn().mockResolvedValue({ path: "approval-gate.jsonc", content: "{}", defaults: approvalDefaults, schema: approvalGateSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="approvalGate" title="权限审批" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	const choices = [...document.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${field.title}"] [role="radio"]`)];
	expect(choices.map((choice) => choice.closest("label")?.textContent)).toEqual(field.oneOf.map(({ title }) => title));
	await click(choices.find((choice) => choice.closest("label")?.textContent === "放行"));
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存审批配置");
	expect(parse(action.content)).toEqual({ ui: { non_interactive: "allow" } });
});

it("审批思考等级按审批模型显示，重置为当前模型时不改写等级配置", async () => {
	const content = '{"ai_review":{"model":"local/review","thinking_level":"xhigh"}}';
	const query = vi.fn().mockResolvedValue({ path: "approval-gate.jsonc", content, defaults: approvalDefaults, schema: approvalGateSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const review: ModelInfo = { provider: "local", id: "review", name: "Review", contextWindow: 4096, thinking: { levels: ["low", "xhigh"], resolved: { xhigh: "xhigh" } } };
	const current: ModelInfo = { ...review, id: "session", name: "Session", thinking: { levels: ["off"], resolved: { xhigh: "off" } } };
	await render(<View><ModuleSettings id="approvalGate" title="权限审批" query={query} send={send} disabled={false} models={[current, review]} currentModel={current} /></View>);
	expect(button(reviewFields.thinking_level.title)?.textContent).toBe("xhigh");
	expectDirty(false);
	await click(button(`重置${reviewFields.model.title}`));
	expect(button(reviewFields.model.title)?.textContent).toContain("使用当前模型");
	expect(button(reviewFields.thinking_level.title)?.textContent).toBe("xhigh（当前按 off 执行）");
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存审批配置");
	expect(parse(action.content)).toEqual({ ai_review: { thinking_level: "xhigh" } });
});

it("AI 审批可分别重置采纳延迟和两项历史上限，保存不改动其他配置", async () => {
	const limits = { auto_apply_seconds: 5, max_turns: 1, max_tool_calls: 0 };
	const content = JSON.stringify({ ai_review: { ...limits, thinking_level: "high" } });
	const query = vi.fn().mockResolvedValue({ path: "approval-gate.jsonc", content, defaults: approvalDefaults, schema: approvalGateSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="approvalGate" title="权限审批" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	for (const key of ["auto_apply_seconds", "max_turns", "max_tool_calls"] as const) {
		const label = reviewFields[key].title;
		const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
		expect(input?.value).toBe(String(limits[key]));
		await click(button(`重置${label}`));
		expect(input?.value).toBe(String(approvalDefaults.ai_review[key]));
	}
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存审批配置");
	expect(parse(action.content)).toEqual({ ai_review: { thinking_level: "high" } });
});

it("非法字段类型停留在源码，修复后恢复原有数字控件", async () => {
	const query = vi.fn().mockResolvedValue({ path: "auto-title.jsonc", content: "{}", defaults: autoTitle, schema: autoTitleSchema });
	const send = vi.fn();
	await render(<View><ModuleSettings id="autoTitle" title="自动标题" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	await click(named("auto-title.jsonc"));
	const source = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="autoTitle 全局 JSONC"]');
	if (!source) throw new Error("缺少配置源码编辑器");
	await act(async () => { source.value = '{"max_messages":"oops"}'; source.dispatchEvent(new window.Event("input", { bubbles: true })); });
	expect(named("表单")?.disabled).toBe(true);
	expect(named("保存")?.disabled).toBe(true);
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("max_messages");
	await act(async () => { source.value = '{"max_messages":3}'; source.dispatchEvent(new window.Event("input", { bubbles: true })); });
	await click(named("表单"));
	expect(document.querySelector<HTMLInputElement>(`input[aria-label="${autoFields.max_messages.title}"]`)?.value).toBe("3");
	await click(named("保存"));
	expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "saveModuleConfig", content: '{"max_messages":3}' }));
});

it("模块保存失败保留草稿，放弃恢复原值，保存成功采用新基准", async () => {
	const content = JSON.stringify({ enabled: !autoTitle.enabled });
	const query = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "auto-title.jsonc", content,
		defaults: autoTitle, schema: autoTitleSchema });
	const send = vi.fn<ConfigCommand>().mockRejectedValueOnce(new Error("保存失败")).mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="autoTitle" title="自动标题" query={query as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	await click(button(`重置${autoToggle}`));
	expectDirty(true);
	expect(button(`重置${autoToggle}`)).toBeNull();
	await click(named("保存"));
	expectDirty(true);
	expect(button(autoToggle)?.getAttribute("aria-checked")).toBe(String(autoTitle.enabled));
	await click(named("放弃"));
	expectDirty(false);
	expect(button(autoToggle)?.getAttribute("aria-checked")).toBe(String(!autoTitle.enabled));
	await click(button(`重置${autoToggle}`));
	await click(named("保存"));
	const action = send.mock.calls[1]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存模块配置");
	expect(action.original).toBe(content);
	expect(parse(action.content)).toEqual({});
	expectDirty(false);
	await click(button(autoToggle));
	expectDirty(true);
	await click(button(autoToggle));
	expectDirty(false);
});

it.each([undefined, true])("MCP 开关 %s 跨表单和源码切换后改回初始值无需保存", async (enabled) => {
	const content = JSON.stringify({ mcpServers: { one: { command: "node", enabled } } });
	const query = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "mcp.json", content });
	await render(<View><McpSettings query={query as Query<GlobalQuery>} send={vi.fn()} disabled={false} /></View>);
	expectDirty(false);
	await click(button("one"));
	expectDirty(true);
	await click(named("mcp.json"));
	await click(named("表单"));
	await click(button("one"));
	expectDirty(false);
	await click(named("mcp.json"));
	expect(document.querySelector<HTMLTextAreaElement>("textarea")?.defaultValue).toBe(content);
});

it("批量保存中不能放弃，单项失败不阻止后续文件，重试只提交剩余草稿", async () => {
	const failure = Promise.withResolvers<void>();
	const send = vi.fn<ConfigCommand>().mockReturnValueOnce(failure.promise).mockResolvedValue(undefined);
	const modules = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "auto-title.jsonc", content: '{"enabled":true}',
		defaults: autoTitle, schema: autoTitleSchema });
	const mcp = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "mcp.json", content: '{"mcpServers":{"one":{"command":"node"}}}' });
	await render(<View>
		<ModuleSettings id="autoTitle" title="自动标题" query={modules as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} />
		<McpSettings query={mcp as Query<GlobalQuery>} send={send} disabled={false} />
	</View>);
	await click(button(autoToggle)); await click(button("one"));
	await click(named("保存"));
	expect(named("放弃")?.disabled).toBe(true);
	expect(send).toHaveBeenCalledTimes(1);
	expect(button(autoToggle)?.getAttribute("aria-checked")).toBe("false");
	await act(async () => failure.reject(new Error("配置已被其他进程修改")));
	expect(send.mock.calls.map(([action]) => action.action)).toEqual(["saveModuleConfig", "saveMcpConfig"]);
	expect(document.body.textContent).toContain("未保存：自动标题：配置已被其他进程修改");
	await click(named("保存"));
	expect(send.mock.calls.map(([action]) => action.action)).toEqual(["saveModuleConfig", "saveMcpConfig", "saveModuleConfig"]);
	expectDirty(false);
});

it("MCP 保存失败保留草稿，放弃和保存保持行节点与正确基准", async () => {
	const content = '{ "mcpServers": { "one": { "command": "node", "enabled": false, "extra": {} } } }';
	const query = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "mcp.json", content });
	const send = vi.fn<ConfigCommand>().mockRejectedValueOnce(new Error("保存失败")).mockResolvedValue(undefined);
	await render(<View><McpSettings query={query as Query<GlobalQuery>} send={send} disabled={false} /></View>);
	const toggle = button("one");
	await click(toggle);
	await click(named("保存"));
	expectDirty(true);
	expect(toggle?.getAttribute("aria-checked")).toBe("true");
	await click(named("放弃"));
	expectDirty(false);
	expect(button("one")).toBe(toggle);
	expect(toggle?.getAttribute("aria-checked")).toBe("false");
	await click(toggle);
	await click(named("保存"));
	expectDirty(false);
	expect(button("one")).toBe(toggle);
	const action = send.mock.calls[1]?.[0];
	if (action?.action !== "saveMcpConfig") throw new Error("未保存 MCP 配置");
	expect(action.original).toBe(content);
	expect(JSON.parse(action.content)).toEqual({ mcpServers: { one: { command: "node", extra: {} } } });
	await click(toggle);
	expectDirty(true);
	await click(toggle);
	expectDirty(false);
});

it.each([
	["appearance", "磨砂材质", "重置界面外观"],
	["desktop", "执行任务时防止空闲睡眠", "重置桌面应用"],
	["desktop", "Web 访问", "重置桌面应用"],
] as const)("GUI %s 改回初始值后禁用保存，分组重置仅在非默认时显示", async (section, label, reset) => {
	const defaults = readGuiDefaults();
	const document: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}\n", value: defaults, defaults };
	const title = reset.slice(2);
	await render(<View><GuiSettingsProvider document={document} send={vi.fn()} query={vi.fn()} disabled={false} refresh={vi.fn()}>
		<Preferences title={title} section={section} /></GuiSettingsProvider></View>);
	expectDirty(false);
	expect(visible(reset)).toBe(false);
	await click(button(label));
	expectDirty(true);
	expect(visible(reset)).toBe(true);
	await click(button(label));
	expectDirty(false);
	expect(visible(reset)).toBe(false);
	expect(button(`重置${label}`)).toBeNull();
});

it("GUI 加载完成后可编辑，加载期间保留其它配置草稿", async () => {
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}", value: defaults, defaults };
	const props = { send: vi.fn(), query: vi.fn(), disabled: false, refresh: vi.fn() };
	const moduleQuery = vi.fn().mockResolvedValue({ path: "auto-title.jsonc", content: "{}", defaults: autoTitle, schema: autoTitleSchema });
	const view = (document: GuiConfigDocument | undefined) => <View><GuiSettingsProvider {...props} document={document}>
		<Preferences title="桌面应用" section="desktop" />
		<ModuleSettings id="autoTitle" title="自动标题" query={moduleQuery} send={props.send} disabled={false} models={[]} currentModel={null} />
	</GuiSettingsProvider></View>;
	await render(view(undefined));
	expect(document.querySelector('[role="status"]')?.textContent).toBe("读取中…");
	expect(button("执行任务时防止空闲睡眠")).toBeNull();
	await click(button(autoToggle));
	const moduleToggle = button(autoToggle);
	await render(view(base));
	expect(button(autoToggle)).toBe(moduleToggle);
	expectDirty(true);
	await click(button(autoToggle));
	expectDirty(false);
	await click(button("执行任务时防止空闲睡眠"));
	expectDirty(true);
});

it("恢复默认不同于初始值时仍需保存，另一项的修改不会被清除", async () => {
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}", value: defaults, defaults };
	const document = editPreference(base, ["prevent_sleep_while_running"], !defaults.prevent_sleep_while_running);
	await render(<View><GuiSettingsProvider document={document} send={vi.fn()} query={vi.fn()} disabled={false} refresh={vi.fn()}>
		<Preferences title="桌面应用" section="desktop" /></GuiSettingsProvider></View>);
	await click(button("执行任务时防止空闲睡眠"));
	expectDirty(true);
	expect(button("重置执行任务时防止空闲睡眠")).toBeNull();
	expect(visible("重置桌面应用")).toBe(false);
	await click(button("使用外部应用打开文件链接"));
	await click(button("执行任务时防止空闲睡眠"));
	expectDirty(true);
	await click(button("使用外部应用打开文件链接"));
	expectDirty(false);
});

async function inputSource(value: string) {
	const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="GUI 设置 JSONC"]');
	if (!input) throw new Error("缺少源码编辑器");
	await act(async () => { input.value = value; input.dispatchEvent(new window.Event("input", { bubbles: true })); });
}

it("GUI 源码错误阻止保存和返回表单，失败与放弃保留正确草稿", async () => {
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}\n", value: defaults, defaults };
	const send = vi.fn<ConfigCommand>().mockRejectedValue(new Error("保存失败"));
	await render(<View><GuiSettingsProvider document={base} send={send} query={vi.fn()} disabled={false} refresh={vi.fn()}>
		<Preferences title="界面外观" section="appearance" /></GuiSettingsProvider></View>);
	await click(named("gui.jsonc"));
	await inputSource('{"theme": 1}');
	expect(named("保存")?.disabled).toBe(true);
	expect(named("表单")?.disabled).toBe(true);
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("gui.jsonc");
	await inputSource('\n{}\n');
	expectDirty(true);
	await click(named("保存"));
	expectDirty(true);
	expect(document.querySelector("textarea")?.defaultValue).toBe('\n{}\n');
	await click(named("放弃"));
	expectDirty(false);
	expect(document.querySelector("textarea")?.defaultValue).toBe(base.content);
});

it("GUI 跨页表单与源码共享草稿，切换视图后统一保存", async () => {
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}\n", value: defaults, defaults };
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const query = vi.fn().mockResolvedValue(base);
	const props = { document: base, send, query, disabled: false, refresh: vi.fn() };
	await render(<View><GuiSettingsProvider {...props}>
		<Preferences title="界面外观" section="appearance" />
		<div data-page="desktop"><Preferences title="桌面应用" section="desktop" /></div>
	</GuiSettingsProvider></View>);
	await click(button("磨砂材质"));
	const openSource = () => click([...document.querySelectorAll<HTMLButtonElement>('[data-page="desktop"] button')].find((entry) => entry.textContent === "gui.jsonc"));
	await openSource();
	expect(parse(document.querySelector("textarea")?.defaultValue ?? "")).toMatchObject({ materials: { enabled: !defaults.materials.enabled } });
	const content = `// 同一份草稿\n${JSON.stringify({ materials: { enabled: !defaults.materials.enabled }, prevent_sleep_while_running: true })}\n`;
	await inputSource(content);
	await click(named("表单"));
	expect(button("执行任务时防止空闲睡眠")?.getAttribute("aria-checked")).toBe("true");
	await openSource();
	expect(document.querySelector("textarea")?.defaultValue).toBe(content);
	await click(named("保存"));
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveGuiConfig", original: base.content, content });
	expectDirty(false);
});

it.each([["MacIntel", "⌘", "⌘ Enter"], ["Win32", "Ctrl", "Ctrl+Enter"], ["Linux x86_64", "Ctrl", "Ctrl+Enter"]])(
	"发送快捷键按 %s 显示键帽，保存 mod-enter", async (platform, key, label) => {
		vi.stubGlobal("navigator", { platform });
		const defaults = { ...readGuiDefaults(), send_shortcut: "enter" as const };
		const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}", value: defaults, defaults };
		const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
		await render(<View><GuiSettingsProvider document={base} send={send} query={vi.fn().mockResolvedValue(base)} disabled={false} refresh={vi.fn()}>
			<Preferences title="消息输入" section="conversation" />
		</GuiSettingsProvider></View>);
		const shortcut = button(label);
		expect([...shortcut?.querySelectorAll("kbd") ?? []].map((key) => key.textContent)).toEqual([key, "Enter"]);
		await click(shortcut);
		await click(named("保存"));
		const action = send.mock.calls[0]?.[0];
		if (action?.action !== "saveGuiConfig") throw new Error("缺少 GUI 保存操作");
		expect(parse(action.content)).toEqual({ send_shortcut: "mod-enter" });
	},
);

it("GUI 三个表单共用一次保存，改回原值只清除对应页面标记", async () => {
	vi.stubGlobal("navigator", { platform: "Win32" });
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}\n", value: defaults, defaults };
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const query = vi.fn().mockResolvedValue(base);
	await render(<View><GuiSettingsProvider document={base} send={send} query={query} disabled={false} refresh={vi.fn()}>
		<Preferences title="界面外观" section="appearance" />
		<Preferences title="桌面应用" section="desktop" />
		<Preferences title="消息输入" section="conversation" />
	</GuiSettingsProvider></View>);
	await click(button("磨砂材质"));
	await click(button("执行任务时防止空闲睡眠"));
	const shortcut = defaults.send_shortcut === "enter" ? "mod-enter" : "enter";
	const choices = document.querySelectorAll('[role="radiogroup"][aria-label="主题"] [role="radio"]');
	expect([...choices].map((choice) => choice.textContent)).toEqual(guiSchema.properties.theme.oneOf.map(({ title }) => title));
	await click(button(shortcut === "enter" ? "Enter" : "Ctrl+Enter"));
	await click(button("Web 访问"));
	expect(document.querySelector("output")?.textContent).toBe("appearance,conversation,desktop");
	await click(button("Web 访问"));
	expect(document.querySelector("output")?.textContent).toBe("appearance,conversation,desktop");
	await click(button("执行任务时防止空闲睡眠"));
	expect(document.querySelector("output")?.textContent).toBe("appearance,conversation");
	await click(named("保存"));
	expect(send).toHaveBeenCalledTimes(1);
	expect(query).toHaveBeenCalledTimes(1);
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveGuiConfig") throw new Error("缺少 GUI 保存操作");
	expect(parse(action.content)).toEqual({ materials: { enabled: !defaults.materials.enabled }, send_shortcut: shortcut });
	expectDirty(false);
});

it("GUI 文件缺失时打开空白源码不标记修改，首次保存传递缺失版本", async () => {
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: null, value: defaults, defaults };
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><GuiSettingsProvider document={base} send={send} query={vi.fn()} disabled={false} refresh={vi.fn()}>
		<Preferences title="桌面应用" section="desktop" /></GuiSettingsProvider></View>);
	await click(named("gui.jsonc"));
	expect(document.querySelector("textarea")?.defaultValue).toBe("");
	expectDirty(false);
	await inputSource("{}");
	await click(named("保存"));
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveGuiConfig", original: null, content: "{}" });
});

it("GUI 源码保存后以新原文为基准放弃，并恢复表单的语义比较", async () => {
	const defaults = readGuiDefaults();
	const base = { state: "ready", path: "gui.jsonc", content: "{}\n", value: defaults, defaults } satisfies ReadyGuiConfig;
	let stored = base.content;
	const send = vi.fn<ConfigCommand>(async (action) => {
		if (action.action !== "saveGuiConfig") throw new Error("错误的保存操作");
		expect(action.original).toBe(stored);
		stored = action.content;
	});
	function SavedView() {
		const [latest, setLatest] = useState<GuiConfigDocument>(base);
		return <View><GuiSettingsProvider document={latest} send={send} query={vi.fn()} disabled={false}
			refresh={async () => { setLatest(readPreferenceSource(base, stored)); }}>
			<Preferences title="桌面应用" section="desktop" />
		</GuiSettingsProvider></View>;
	}
	await render(<SavedView />);
	await click(named("gui.jsonc"));
	const content = '\n// 保留格式\n{ "send_shortcut": "enter" }\n\n';
	await inputSource(content);
	await click(named("保存"));
	expectDirty(false);
	await inputSource(base.content);
	await click(named("放弃"));
	expect(document.querySelector("textarea")?.defaultValue).toBe(content);
	await click(named("表单"));
	await click(button("执行任务时防止空闲睡眠"));
	await click(button("执行任务时防止空闲睡眠"));
	expectDirty(false);
	await click(named("gui.jsonc"));
	expect(document.querySelector("textarea")?.defaultValue).toBe(content);
	await inputSource(`\n${content}`);
	await click(named("保存"));
	expect(stored).toBe(`\n${content}`);
});

it("GUI 损坏文件可通过共享源码修复，放弃恢复原来的错误文档", async () => {
	const defaults = readGuiDefaults();
	const base: GuiConfigDocument = { state: "error", path: "gui.jsonc", content: "{", message: "文件损坏", defaults };
	const send = vi.fn<ConfigCommand>().mockRejectedValue(new Error("保存失败"));
	await render(<View><GuiSettingsProvider document={base} send={send} query={vi.fn()} disabled={false} refresh={vi.fn()}>
		<Preferences title="桌面应用" section="desktop" />
	</GuiSettingsProvider></View>);
	await click(named("gui.jsonc"));
	await inputSource("{}\n");
	await click(named("表单"));
	await click(button("执行任务时防止空闲睡眠"));
	await click(named("保存"));
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "saveGuiConfig", original: "{" }));
	expectDirty(true);
	await click(named("放弃"));
	await click(named("gui.jsonc"));
	expect(document.querySelector("textarea")?.defaultValue).toBe("{");
	expectDirty(false);
});

it("材质区域默认值不显示重置按钮", async () => {
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}", value: defaults, defaults };
	await render(<View><GuiSettingsProvider document={base} send={vi.fn()} query={vi.fn()} disabled={false} refresh={vi.fn()}>
		<Preferences title="界面外观" section="appearance" /></GuiSettingsProvider></View>);
	await click(named("分区调整"));
	expect(button("重置内容画布材质")).toBeNull();
});
