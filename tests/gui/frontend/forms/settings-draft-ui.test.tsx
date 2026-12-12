import { readFileSync } from "node:fs";
import approvalDefaults from "../../../harness/tools/approval/policy-fixture.json" with { type: "json" };
import approvalGateSchema from "../../../../agent/schemas/approval-gate.schema.json" with { type: "json" };
import type { GuiModel } from "../../../../src/gui/shared/protocol/state.ts";
import modelSchema from "../../../../agent/schemas/model.schema.json" with { type: "json" };
import subagentSchema from "../../../../agent/schemas/subagent.schema.json" with { type: "json" };
import autoTitleSchema from "../../../../agent/schemas/auto-title.schema.json" with { type: "json" };
import noticesSchema from "../../../../agent/schemas/notices.schema.json" with { type: "json" };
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
import { readGuiDefaults } from "../../../../src/gui/host/config/preferences.ts";
import { editPreference, readPreferenceSource, type ReadyGuiConfig } from "../../../../src/gui/frontend/features/preferences/gui-settings-draft.ts";
import type { GuiConfigDocument } from "../../../../src/gui/shared/config/preferences.ts";
import type { GlobalQuery, Query } from "../../../../src/gui/shared/protocol/queries.ts";
import type { ConfigCommand } from "../../../../src/gui/frontend/connection/connection.ts";
import { useReactFixture } from "../../helpers/react-fixture.ts";

vi.mock("../../../../src/gui/frontend/forms/source-editor.tsx", () => ({
	SourceEditor: ({ label, value, disabled, onChange }: ComponentProps<typeof SourceEditor>) =>
		<textarea aria-label={label} value={value} disabled={disabled} onInput={(event) => onChange(event.currentTarget.value)} />,
}));

const render = useReactFixture();
const autoTitleDefaults = readFileSync(new URL("../../../../agent/defaults/auto-title.jsonc", import.meta.url), "utf8");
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
		defaults: autoTitleDefaults, schema: autoTitleSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="autoTitle" title="自动标题" query={query as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	expectDirty(false);
	expect(button("重置自动生成标题")).toBeNull();
	await click(button("自动生成标题"));
	expectDirty(true);
	expect(button("重置自动生成标题")).not.toBeNull();
	await click(button("自动生成标题"));
	expectDirty(false);
	expect(send).not.toHaveBeenCalled();
	await click(named("auto-title.jsonc"));
	expect(document.querySelector<HTMLTextAreaElement>("textarea")?.defaultValue).toBe(content);
});

it("正文消息上限默认五条，自动命名关闭时仍可配置并保存", async () => {
	const query = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "auto-title.jsonc", content: "{}",
		defaults: autoTitleDefaults, schema: autoTitleSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="autoTitle" title="自动标题" query={query as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	const limit = () => document.querySelector<HTMLInputElement>('input[aria-label="正文消息上限"]');
	expect(limit()?.value).toBe("5");
	expect(limit()?.getAttribute("type")).toBe("number");
	expect(limit()?.getAttribute("min")).toBe("1");
	expect(limit()?.getAttribute("step")).toBe("1");
	expect(limit()?.disabled).toBe(false);
	expect(button("标题模型")?.disabled).toBe(false);
	await click(named("auto-title.jsonc"));
	const source = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="autoTitle 全局 JSONC"]');
	if (!source) throw new Error("缺少配置源码编辑器");
	await act(async () => { source.value = '{"max_messages":3}'; source.dispatchEvent(new window.Event("input", { bubbles: true })); });
	await click(named("表单"));
	expect(limit()?.value).toBe("3");
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存模块配置");
	expect(parse(action.content)).toEqual({ max_messages: 3 });
});

it("可关闭默认启用的 Pi SDK 更新检查并开启用量提示，保存时保留自定义费用阈值", async () => {
	const defaults = readFileSync(new URL("../../../../agent/defaults/notices.jsonc", import.meta.url), "utf8");
	const content = '{"thresholds":{"cache_miss_cost_usd":0.025}}';
	const query = vi.fn().mockResolvedValue({ path: "notices.jsonc", content, defaults, schema: noticesSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="notices" title="消息通知" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	expect(button("启动时检查 Pi SDK 更新")?.getAttribute("aria-checked")).toBe("true");
	await click(button("启动时检查 Pi SDK 更新"));
	for (const label of ["缓存未命中提示", "缓存保温费用提示", "压缩与分支摘要费用提示"]) {
		expect(button(label)?.getAttribute("aria-checked")).toBe("false");
		await click(button(label));
	}
	await click(named("提示阈值"));
	const cost = document.querySelector<HTMLInputElement>('input[aria-label="额外费用提示阈值"]');
	expect(cost?.getAttribute("aria-description")).toBe("$");
	expect(cost?.nextElementSibling?.textContent).toBe("$");
	expect(cost?.value).toBe("0.025");
	expect(cost?.getAttribute("step")).toBe("any");
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存用量提示");
	expect(parse(action.content)).toEqual({ pi_sdk_update: false, cache_misses: true, cache_warming: true, compaction_costs: true, thresholds: { cache_miss_cost_usd: 0.025 } });
});

it("模型偏好表单不展示新会话选项，关闭重试时保留聊天界面保存的模型配置", async () => {
	const defaults = readFileSync(new URL("../../../../agent/defaults/model.jsonc", import.meta.url), "utf8");
	const preferences = { default_provider: "local", default_model: "mini", default_thinking_level: "high", enabled_models: ["local/mini"] };
	const query = vi.fn().mockResolvedValue({ path: "model.jsonc", content: JSON.stringify(preferences), defaults, schema: modelSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="model" title="模型偏好" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	expect(document.body.textContent).not.toMatch(/新建会话|默认模型|默认思考等级|常用模型/);
	await click(button("自动重试"));
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存模型配置");
	expect(parse(action.content)).toEqual({ ...preferences, retry: { enabled: false } });
});

it("子代理的默认思考等级可独立重置，不改动默认模型", async () => {
	const defaults = readFileSync(new URL("../../../../agent/defaults/subagent.jsonc", import.meta.url), "utf8");
	const query = vi.fn().mockResolvedValue({ path: "subagent.jsonc", content: '{"default_model":"local/worker","default_thinking_level":"high"}', defaults, schema: subagentSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="subagent" title="子代理" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	expect(button("默认思考等级")?.textContent).toBe("high");
	await click(button("重置默认思考等级"));
	expect(button("默认思考等级")?.textContent).toBe("使用当前思考等级");
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存子代理配置");
	expect(parse(action.content)).toEqual({ default_model: "local/worker" });
	await click(button("重置默认模型"));
	expect(button("默认模型")?.textContent).toBe("使用当前模型");
});

it("审批思考等级按审批模型显示，重置为当前模型时不改写等级配置", async () => {
	const content = '{"ai_review":{"model":"local/review","thinking_level":"xhigh"}}';
	const query = vi.fn().mockResolvedValue({ path: "approval-gate.jsonc", content, defaults: JSON.stringify(approvalDefaults), schema: approvalGateSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const review: GuiModel = { provider: "local", id: "review", name: "Review", contextWindow: 4096, thinking: { levels: ["low", "xhigh"], resolved: { xhigh: "xhigh" } } };
	const current: GuiModel = { ...review, id: "session", name: "Session", thinking: { levels: ["off"], resolved: { xhigh: "off" } } };
	await render(<View><ModuleSettings id="approvalGate" title="权限审批" query={query} send={send} disabled={false} models={[current, review]} currentModel={current} /></View>);
	expect(button("思考等级")?.textContent).toBe("xhigh");
	expectDirty(false);
	await click(button("重置审批模型"));
	expect(button("审批模型")?.textContent).toContain("使用当前模型");
	expect(button("思考等级")?.textContent).toBe("off");
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存审批配置");
	expect(parse(action.content)).toEqual({ ai_review: { thinking_level: "xhigh" } });
});

it("AI 审批可分别重置采纳延迟和两项历史上限，保存不改动其他配置", async () => {
	const content = '{"ai_review":{"auto_apply_seconds":5,"max_turns":1,"max_tool_calls":0,"thinking_level":"high"}}';
	const query = vi.fn().mockResolvedValue({ path: "approval-gate.jsonc", content, defaults: JSON.stringify(approvalDefaults), schema: approvalGateSchema });
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="approvalGate" title="权限审批" query={query} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	for (const [label, saved, fallback] of [
		["自动采纳延迟（0 不自动采纳）", "5", approvalDefaults.ai_review.auto_apply_seconds],
		["对话轮数上限", "1", approvalDefaults.ai_review.max_turns], ["历史工具调用数上限", "0", approvalDefaults.ai_review.max_tool_calls],
	] as const) {
		const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
		expect(input?.value).toBe(saved);
		await click(button(`重置${label}`));
		expect(input?.value).toBe(String(fallback));
	}
	await click(named("保存"));
	const action = send.mock.calls[0]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存审批配置");
	expect(parse(action.content)).toEqual({ ai_review: { thinking_level: "high" } });
});

it("非法字段类型停留在源码，修复后恢复原有数字控件", async () => {
	const query = vi.fn().mockResolvedValue({ path: "auto-title.jsonc", content: "{}", defaults: autoTitleDefaults, schema: autoTitleSchema });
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
	expect(document.querySelector<HTMLInputElement>('input[aria-label="正文消息上限"]')?.value).toBe("3");
	await click(named("保存"));
	expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "saveModuleConfig", content: '{"max_messages":3}' }));
});

it("模块保存失败保留草稿，放弃恢复原值，保存成功采用新基准", async () => {
	const content = '{"enabled":true}';
	const query = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "auto-title.jsonc", content,
		defaults: autoTitleDefaults, schema: autoTitleSchema });
	const send = vi.fn<ConfigCommand>().mockRejectedValueOnce(new Error("保存失败")).mockResolvedValue(undefined);
	await render(<View><ModuleSettings id="autoTitle" title="自动标题" query={query as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} /></View>);
	await click(button("重置自动生成标题"));
	expectDirty(true);
	expect(button("重置自动生成标题")).toBeNull();
	await click(named("保存"));
	expectDirty(true);
	expect(button("自动生成标题")?.getAttribute("aria-checked")).toBe("false");
	await click(named("放弃"));
	expectDirty(false);
	expect(button("自动生成标题")?.getAttribute("aria-checked")).toBe("true");
	await click(button("重置自动生成标题"));
	await click(named("保存"));
	const action = send.mock.calls[1]?.[0];
	if (action?.action !== "saveModuleConfig") throw new Error("未保存模块配置");
	expect(action.original).toBe(content);
	expect(parse(action.content)).toEqual({});
	expectDirty(false);
	await click(button("自动生成标题"));
	expectDirty(true);
	await click(button("自动生成标题"));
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
		defaults: autoTitleDefaults, schema: autoTitleSchema });
	const mcp = vi.fn<Query<GlobalQuery>>().mockResolvedValue({ path: "mcp.json", content: '{"mcpServers":{"one":{"command":"node"}}}' });
	await render(<View>
		<ModuleSettings id="autoTitle" title="自动标题" query={modules as Query<GlobalQuery>} send={send} disabled={false} models={[]} currentModel={null} />
		<McpSettings query={mcp as Query<GlobalQuery>} send={send} disabled={false} />
	</View>);
	await click(button("自动生成标题")); await click(button("one"));
	await act(async () => { named("保存")?.click(); named("放弃")?.click(); });
	expect(send).toHaveBeenCalledTimes(1);
	expect(button("自动生成标题")?.getAttribute("aria-checked")).toBe("false");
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
	const moduleQuery = vi.fn().mockResolvedValue({ path: "auto-title.jsonc", content: "{}", defaults: autoTitleDefaults, schema: autoTitleSchema });
	const view = (document: GuiConfigDocument | undefined) => <View><GuiSettingsProvider {...props} document={document}>
		<Preferences title="桌面应用" section="desktop" />
		<ModuleSettings id="autoTitle" title="自动标题" query={moduleQuery} send={props.send} disabled={false} models={[]} currentModel={null} />
	</GuiSettingsProvider></View>;
	await render(view(undefined));
	expect(document.querySelector('[role="status"]')?.textContent).toBe("读取中…");
	expect(button("执行任务时防止空闲睡眠")).toBeNull();
	await click(button("自动生成标题"));
	const moduleToggle = button("自动生成标题");
	await render(view(base));
	expect(button("自动生成标题")).toBe(moduleToggle);
	expectDirty(true);
	await click(button("自动生成标题"));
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

it("GUI 三个表单共用一次保存，改回原值只清除对应页面标记", async () => {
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
	await click(named("Enter"));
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
	expect(parse(action.content)).toEqual({ materials: { enabled: !defaults.materials.enabled }, send_shortcut: "enter" });
	expectDirty(false);
});

it("GUI 源码保存后以新原文为基准放弃，并恢复表单的语义比较", async () => {
	const defaults = readGuiDefaults();
	const base: ReadyGuiConfig = { state: "ready", path: "gui.jsonc", content: "{}\n", value: defaults, defaults };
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
