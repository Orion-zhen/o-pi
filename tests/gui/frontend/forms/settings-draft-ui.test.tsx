import { parse } from "jsonc-parser";
import { act, useState } from "react";
import { beforeEach, expect, it, onTestFinished, vi, type Mock } from "vitest";
import { button, click, named } from "./form-fixture.ts";
import { expectSourceBlocked, input, renderSettings, saveConfig, source } from "./settings-fixture.tsx";
import { mcpForm, moduleProps, modules, renderModule } from "./config-fixture.tsx";
import * as popover from "../../../../src/gui/frontend/ui/popover.tsx";
import { ModuleSettings } from "../../../../src/gui/frontend/features/modules/module-settings.tsx";
import type { ConfigCommand } from "../../../../src/gui/frontend/connection/connection.ts";
import type { GuiSettings } from "../../../../src/gui/frontend/features/preferences/gui-settings.tsx";
import { GuiSettingsProvider } from "../../../../src/gui/frontend/features/preferences/gui-settings-state.tsx";
import { editPreference, type GuiSection, type ReadyGuiConfig } from "../../../../src/gui/frontend/features/preferences/gui-settings-draft.ts";
import { readGuiDefaults } from "../../../../src/host/config/preferences.ts";
import type { Notices } from "../../../../src/harness/session/settings/types.ts";
import type { ModelInfo } from "../../../../src/protocol/session-snapshot.ts";
import type { GuiConfigDocument } from "../../../../src/protocol/config/preferences.ts";
import { parseGuiConfig } from "../../../../src/protocol/config/parse-preferences.ts";
import guiSchema from "../../../../agent/schemas/gui.schema.json" with { type: "json" };

const autoTitle = modules.autoTitle.defaults;
const autoFields = modules.autoTitle.schema.properties;
const autoToggle = autoFields.enabled.title;
const reviewFields = modules.approvalGate.schema.properties.ai_review.properties;
const limit = () => document.querySelector<HTMLInputElement>(`input[aria-label="${autoFields.max_messages.title}"]`);
let Preferences: typeof GuiSettings;
beforeEach(async () => {
	window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
	Preferences = (await import("../../../../src/gui/frontend/features/preferences/gui-settings.tsx")).GuiSettings;
});

async function saveModule(send: Mock<ConfigCommand>) {
	const { content } = await saveConfig(send, "saveModuleConfig");
	return parse(content);
}

function expectDirty(dirty: boolean) {
	for (const label of ["保存", "放弃"]) expect(named(label)?.disabled, label).toBe(!dirty);
}

it("模块开关改回初始值后无需保存，默认值隐藏重置", async () => {
	const content = "{}";
	const send = await renderModule("autoTitle", content);
	expectDirty(false);
	expect(button(`重置${autoToggle}`)).toBeNull();
	await click(button(autoToggle));
	expectDirty(true);
	expect(button(`重置${autoToggle}`)).not.toBeNull();
	await click(button(autoToggle));
	expectDirty(false);
	expect(send).not.toHaveBeenCalled();
	await click("auto-title.jsonc");
	expect(source().defaultValue).toBe(content);
});

it("正文消息上限显示随包默认值，自动命名关闭时仍可配置并保存", async () => {
	const send = await renderModule("autoTitle", '{"enabled":false}');
	expect(limit()?.value).toBe(String(autoTitle.max_messages));
	expect(limit()?.getAttribute("type")).toBe("number");
	expect(limit()?.getAttribute("min")).toBe(String(autoFields.max_messages.minimum));
	expect(limit()?.getAttribute("step")).toBe("1");
	expect(limit()?.disabled).toBe(false);
	expect(button(autoFields.model.title)?.disabled).toBe(false);
	await click("auto-title.jsonc");
	const editor = source("autoTitle 全局 JSONC");
	const max_messages = autoTitle.max_messages === 3 ? 4 : 3;
	await input(JSON.stringify({ enabled: false, max_messages }), editor);
	await click("表单");
	expect(limit()?.value).toBe(String(max_messages));
	expect(await saveModule(send)).toEqual({ enabled: false, max_messages });
});

it("切换 Pi SDK 更新检查和用量提示，保存时保留自定义费用阈值", async () => {
	const { defaults, schema } = modules.notices;
	const content = '{"thresholds":{"cache_miss_cost_usd":0.025}}';
	const send = await renderModule("notices", content);
	const changes: Partial<Notices> = {};
	for (const key of ["pi_sdk_update", "cache_misses", "cache_warming", "compaction_costs"] as const) {
		const toggle = button(schema.properties[key].title);
		expect(toggle?.getAttribute("aria-checked")).toBe(String(defaults[key]));
		await click(toggle);
		changes[key] = !defaults[key];
	}
	await click("提示阈值");
	const label = schema.properties.thresholds.properties.cache_miss_cost_usd.title;
	const cost = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
	expect(cost?.getAttribute("aria-description")).toBe("$");
	expect(cost?.nextElementSibling?.textContent).toBe("$");
	expect(cost?.value).toBe("0.025");
	expect(cost?.getAttribute("step")).toBe("any");
	expect(await saveModule(send)).toEqual({ ...changes, thresholds: { cache_miss_cost_usd: 0.025 } });
});

it("模型偏好表单不展示新会话选项，切换重试时保留聊天界面保存的模型配置", async () => {
	const { defaults, schema } = modules.model;
	const preferences = { default_provider: "local", default_model: "mini", default_thinking_level: "high", enabled_models: ["local/mini"] };
	const send = await renderModule("model", JSON.stringify(preferences));
	const fields = schema.properties;
	for (const label of ["新建会话", fields.default_model.title, fields.default_thinking_level.title, fields.enabled_models.title])
		expect(document.body.textContent).not.toContain(label);
	await click(button(fields.retry.properties.enabled.title));
	expect(await saveModule(send)).toEqual({ ...preferences, retry: { enabled: !defaults.retry.enabled } });
});

it("子代理的默认思考等级可独立重置，不改动默认模型", async () => {
	const { defaults, schema } = modules.subagent;
	const model = schema.properties.default_model.title;
	const thinking = schema.properties.default_thinking_level.title;
	const default_model = defaults.default_model === "local/worker" ? "local/other" : "local/worker";
	const default_thinking_level = defaults.default_thinking_level === "high" ? "low" : "high";
	const content = JSON.stringify({ default_model, default_thinking_level });
	const send = await renderModule("subagent", content);
	expect(button(thinking)?.textContent).toBe(default_thinking_level);
	await click(button(`重置${thinking}`));
	expect(button(thinking)?.textContent).toBe(defaults.default_thinking_level ?? "使用当前思考等级");
	expect(await saveModule(send)).toEqual({ default_model });
	await click(button(`重置${model}`));
	expect(button(model)?.textContent).toBe(defaults.default_model ?? "使用当前模型");
});

it("调整搜索顺序、分组和启用状态后保存网络配置", async () => {
	const websearch = { primary_providers: ["brave_api", "exa_api", "tavily"], auxiliary_providers: ["exa_mcp", "tinyfish", "anysearch"] };
	const send = await renderModule("webTools", JSON.stringify({ websearch }));
	expect(button("上移 Brave")?.disabled).toBe(true);
	await click(button("上移 Exa"));
	await click(button("设为辅助引擎 Tavily"));
	expect(button("设为主引擎 Tavily")).not.toBeNull();
	await click(button("Brave"));
	expect(await saveModule(send)).toEqual({ websearch: {
		primary_providers: ["exa_api", "brave_api"], auxiliary_providers: [...websearch.auxiliary_providers, "tavily"], brave_api: { enabled: false },
	} });
});

it("审批思考等级按审批模型显示，重置为当前模型时不改写等级配置", async () => {
	const content = '{"ai_review":{"model":"local/review","thinking_level":"xhigh"}}';
	const review: ModelInfo = { provider: "local", id: "review", name: "Review", contextWindow: 4096, thinking: { levels: ["low", "xhigh"], resolved: { xhigh: "xhigh" } } };
	const current: ModelInfo = { ...review, id: "session", name: "Session", thinking: { levels: ["off"], resolved: { xhigh: "off" } } };
	const send = await renderModule("approvalGate", content, { models: [current, review], currentModel: current });
	expect(button(reviewFields.thinking_level.title)?.textContent).toBe("xhigh");
	expectDirty(false);
	await click(button(`重置${reviewFields.model.title}`));
	expect(button(reviewFields.model.title)?.textContent).toContain("使用当前模型");
	expect(button(reviewFields.thinking_level.title)?.textContent).toBe("xhigh（当前按 off 执行）");
	expect(await saveModule(send)).toEqual({ ai_review: { thinking_level: "xhigh" } });
});

it("AI 审批可分别重置采纳延迟和两项历史上限，保存不改动其他配置", async () => {
	const limits = { auto_apply_seconds: 5, max_turns: 1, max_tool_calls: 0 };
	const content = JSON.stringify({ ai_review: { ...limits, thinking_level: "high" } });
	const send = await renderModule("approvalGate", content);
	for (const key of ["auto_apply_seconds", "max_turns", "max_tool_calls"] as const) {
		const label = reviewFields[key].title;
		const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
		expect(input?.value).toBe(String(limits[key]));
		await click(button(`重置${label}`));
		expect(input?.value).toBe(String(modules.approvalGate.defaults.ai_review[key]));
	}
	expect(await saveModule(send)).toEqual({ ai_review: { thinking_level: "high" } });
});

it("非法字段类型停留在源码，修复后恢复原有数字控件", async () => {
	const send = await renderModule("autoTitle", "{}");
	await click("auto-title.jsonc");
	const editor = source("autoTitle 全局 JSONC");
	await input('{"max_messages":"oops"}', editor);
	expectSourceBlocked();
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("max_messages");
	await input('{"max_messages":3}', editor);
	await click("表单");
	expect(limit()?.value).toBe("3");
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "saveModuleConfig", content: '{"max_messages":3}' }));
});

it("模块保存失败保留草稿，放弃恢复原值，保存成功采用新基准", async () => {
	const content = JSON.stringify({ enabled: !autoTitle.enabled });
	const send = await renderModule("autoTitle", content);
	send.mockRejectedValueOnce(new Error("保存失败"));
	await click(button(`重置${autoToggle}`));
	expectDirty(true);
	expect(button(`重置${autoToggle}`)).toBeNull();
	await click("保存");
	expectDirty(true);
	expect(button(autoToggle)?.getAttribute("aria-checked")).toBe(String(autoTitle.enabled));
	await click("放弃");
	expectDirty(false);
	expect(button(autoToggle)?.getAttribute("aria-checked")).toBe(String(!autoTitle.enabled));
	await click(button(`重置${autoToggle}`));
	const action = await saveConfig(send, "saveModuleConfig", 1);
	expect(action.original).toBe(content);
	expect(parse(action.content)).toEqual({});
	expectDirty(false);
	await click(button(autoToggle));
	expectDirty(true);
	await click(button(autoToggle));
	expectDirty(false);
});

it.each([
	[{ type: "stdio", command: "node", url: "https://unused.example" }, "本地进程 · node", "启动程序"],
	[{ command: "uvx", url: 42 }, "本地进程 · uvx", "启动程序"],
	[{ command: "node", url: "https://docs.example/private" }, "HTTP · docs.example", "服务地址"],
	[{ type: "http", command: "node", url: 42 }, "HTTP · 未填写有效地址", "服务地址"],
] as const)("MCP 列表与表单使用相同的连接方式：%s", async (config, summary, field) => {
	const content = JSON.stringify({ mcpServers: { docs: config } });
	await renderSettings(mcpForm(content, vi.fn()));
	const entry = button("编辑 docs");
	expect(entry?.textContent).toContain(summary);
	await click(entry);
	const input = document.querySelector<HTMLInputElement>(`input[aria-label="${field}"]`);
	expect(input?.value).toBe(String(field === "启动程序" ? config.command : config.url));
	expectDirty(false);
	await click(button("docs"));
	await click("mcp.json");
	expect(JSON.parse(source().defaultValue)).toEqual({ mcpServers: { docs: { ...config, enabled: false } } });
});

it.each([undefined, true])("MCP 开关 %s 跨表单和源码切换后改回初始值无需保存", async (enabled) => {
	const content = JSON.stringify({ mcpServers: { one: { command: "node", enabled } } });
	await renderSettings(mcpForm(content, vi.fn()));
	expectDirty(false);
	await click(button("one"));
	expectDirty(true);
	await click("mcp.json");
	await click("表单");
	await click(button("one"));
	expectDirty(false);
	await click("mcp.json");
	expect(source().defaultValue).toBe(content);
});

it("批量保存中不能放弃，单项失败不阻止后续文件，重试只提交剩余草稿", async () => {
	const failure = Promise.withResolvers<void>();
	const send = vi.fn<ConfigCommand>().mockReturnValueOnce(failure.promise).mockResolvedValue(undefined);
	await renderSettings(<>
		<ModuleSettings {...moduleProps("autoTitle", '{"enabled":true}', send)} />
		{mcpForm('{"mcpServers":{"one":{"command":"node"}}}', send)}
	</>);
	await click(button(autoToggle));
	await click(button("one"));
	await click("保存");
	expect(named("放弃")?.disabled).toBe(true);
	expect(send).toHaveBeenCalledTimes(1);
	expect(button(autoToggle)?.getAttribute("aria-checked")).toBe("false");
	await act(async () => failure.reject(new Error("配置已被其他进程修改")));
	expect(send.mock.calls.map(([action]) => action.action)).toEqual(["saveModuleConfig", "saveMcpConfig"]);
	expect(document.body.textContent).toContain("未保存：自动标题：配置已被其他进程修改");
	await click("保存");
	expect(send.mock.calls.map(([action]) => action.action)).toEqual(["saveModuleConfig", "saveMcpConfig", "saveModuleConfig"]);
	expectDirty(false);
});

it("MCP 保存失败保留草稿，放弃和保存保持行节点与正确基准", async () => {
	const content = '{ "mcpServers": { "one": { "command": "node", "enabled": false, "extra": {} } } }';
	const send = vi.fn<ConfigCommand>().mockRejectedValueOnce(new Error("保存失败")).mockResolvedValue(undefined);
	await renderSettings(mcpForm(content, send));
	const toggle = button("one");
	await click(toggle);
	await click("保存");
	expectDirty(true);
	expect(toggle?.getAttribute("aria-checked")).toBe("true");
	await click("放弃");
	expectDirty(false);
	expect(button("one")).toBe(toggle);
	expect(toggle?.getAttribute("aria-checked")).toBe("false");
	await click(toggle);
	const action = await saveConfig(send, "saveMcpConfig", 1);
	expectDirty(false);
	expect(button("one")).toBe(toggle);
	expect(action.original).toBe(content);
	expect(JSON.parse(action.content)).toEqual({ mcpServers: { one: { command: "node", extra: {} } } });
	await click(toggle);
	expectDirty(true);
	await click(toggle);
	expectDirty(false);
});

const titles = { appearance: "界面外观", desktop: "桌面应用", conversation: "消息输入" };
function guiDocument(content = "{}\n", defaults = readGuiDefaults()) {
	return { state: "ready", path: "gui.jsonc", content, value: defaults, defaults } satisfies ReadyGuiConfig;
}

async function renderGui(base: GuiConfigDocument, ...sections: GuiSection[]) {
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const query = vi.fn().mockResolvedValue(base);
	await renderSettings(<GuiSettingsProvider document={base} send={send} query={query} disabled={false} refresh={vi.fn()}>
		{sections.map(section => <div key={section} data-page={section}>
			<Preferences title={titles[section]} section={section} />
		</div>)}
	</GuiSettingsProvider>);
	return { send, query };
}

function visible(label: string) {
	const element = button(label);
	return element !== null && element.closest('[aria-hidden="true"]') === null;
}

const inputSource = (value: string) => input(value, source("GUI 设置 JSONC"));

it.each([
	["appearance", "磨砂材质", "重置界面外观"],
	["desktop", "执行任务时防止空闲睡眠", "重置桌面应用"],
	["desktop", "Web 访问", "重置桌面应用"],
] as const)("GUI %s 改回初始值后禁用保存，分组重置仅在非默认时显示", async (section, label, reset) => {
	await renderGui(guiDocument(), section);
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

it("清空界面字体保存空链，重置才继承内置字体", async () => {
	const inline = vi.spyOn(popover, "PopoverContent").mockImplementation(({ children }) => <>{children}</>);
	onTestFinished(() => inline.mockRestore());
	const base = editPreference(guiDocument(), ["fonts", "ui"], ["Custom"]);
	const { send } = await renderGui(base, "appearance");
	await click(button("删除 Custom"));
	expect(button("界面字体")?.textContent).toBe("系统默认");
	const cleared = await saveConfig(send, "saveGuiConfig");
	expect(parse(cleared.content)).toEqual({ fonts: { ui: [] } });

	const reset = await renderGui(parseGuiConfig(base, cleared.content), "appearance");
	await click(button("重置界面字体"));
	expect(button("界面字体")?.textContent).toBe(base.defaults.fonts.ui.join(", "));
	expect(parse((await saveConfig(reset.send, "saveGuiConfig")).content)).not.toHaveProperty("fonts.ui");
});

it("GUI 加载完成后可编辑，加载期间保留其它配置草稿", async () => {
	const base = guiDocument("{}");
	const props = { send: vi.fn(), query: vi.fn(), disabled: false, refresh: vi.fn() };
	const module = moduleProps("autoTitle", "{}", props.send);
	const view = (document: GuiConfigDocument | undefined) => renderSettings(<GuiSettingsProvider {...props} document={document}>
		<Preferences title="桌面应用" section="desktop" />
		<ModuleSettings {...module} />
	</GuiSettingsProvider>);
	await view(undefined);
	expect(document.querySelector('[role="status"]')?.textContent).toBe("读取中…");
	expect(button("执行任务时防止空闲睡眠")).toBeNull();
	await click(button(autoToggle));
	const moduleToggle = button(autoToggle);
	await view(base);
	expect(button(autoToggle)).toBe(moduleToggle);
	expectDirty(true);
	await click(button(autoToggle));
	expectDirty(false);
	await click(button("执行任务时防止空闲睡眠"));
	expectDirty(true);
});

it("恢复默认不同于初始值时仍需保存，另一项的修改不会被清除", async () => {
	const base = guiDocument("{}");
	const document = editPreference(base, ["prevent_sleep_while_running"], !base.defaults.prevent_sleep_while_running);
	await renderGui(document, "desktop");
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

it("GUI 源码错误阻止保存和返回表单，失败与放弃保留正确草稿", async () => {
	const base = guiDocument();
	const { send } = await renderGui(base, "appearance");
	send.mockRejectedValue(new Error("保存失败"));
	await click("gui.jsonc");
	await inputSource('{"theme": 1}');
	expectSourceBlocked();
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("gui.jsonc");
	await inputSource('\n{}\n');
	expectDirty(true);
	await click("保存");
	expectDirty(true);
	expect(source().defaultValue).toBe('\n{}\n');
	await click("放弃");
	expectDirty(false);
	expect(source().defaultValue).toBe(base.content);
});

it("GUI 源码连续输入时更新未保存页面，保存使用最新文本", async () => {
	const base = guiDocument();
	const { send } = await renderGui(base, "appearance");
	await click("gui.jsonc");
	await inputSource("{");
	expectSourceBlocked();
	await inputSource(JSON.stringify({ prevent_sleep_while_running: !base.defaults.prevent_sleep_while_running }));
	expect(document.querySelector("output")?.textContent).toBe("appearance,desktop");
	const content = `// 最终版本\n${source().defaultValue}\n`;
	await inputSource(content);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveGuiConfig", original: base.content, content });
});

it("GUI 跨页表单与源码共享草稿，切换视图后统一保存", async () => {
	const base = guiDocument();
	const materials = { enabled: !base.defaults.materials.enabled };
	const { send } = await renderGui(base, "appearance", "desktop");
	await click(button("磨砂材质"));
	const openSource = () => click(named("gui.jsonc", document.querySelector('[data-page="desktop"]')));
	await openSource();
	expect(parse(source().defaultValue)).toMatchObject({ materials });
	const content = `// 同一份草稿\n${JSON.stringify({ materials, prevent_sleep_while_running: true })}\n`;
	await inputSource(content);
	await click("表单");
	expect(button("执行任务时防止空闲睡眠")?.getAttribute("aria-checked")).toBe("true");
	await openSource();
	expect(source().defaultValue).toBe(content);
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveGuiConfig", original: base.content, content });
	expectDirty(false);
});

it.each([["MacIntel", "⌘", "⌘ Enter"], ["Win32", "Ctrl", "Ctrl+Enter"], ["Linux x86_64", "Ctrl", "Ctrl+Enter"]])(
	"发送快捷键按 %s 显示键帽，保存 mod-enter", async (platform, key, label) => {
		vi.stubGlobal("navigator", { platform });
		const defaults = { ...readGuiDefaults(), send_shortcut: "enter" as const };
		const { send } = await renderGui(guiDocument("{}", defaults), "conversation");
		const shortcut = button(label);
		expect([...shortcut?.querySelectorAll("kbd") ?? []].map((key) => key.textContent)).toEqual([key, "Enter"]);
		await click(shortcut);
		const action = await saveConfig(send, "saveGuiConfig");
		expect(parse(action.content)).toEqual({ send_shortcut: "mod-enter" });
	},
);

it("GUI 三个表单共用一次保存，改回原值只清除对应页面标记", async () => {
	vi.stubGlobal("navigator", { platform: "Win32" });
	const base = guiDocument();
	const { defaults } = base;
	const { send, query } = await renderGui(base, "appearance", "desktop", "conversation");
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
	const action = await saveConfig(send, "saveGuiConfig");
	expect(send).toHaveBeenCalledTimes(1);
	expect(query).toHaveBeenCalledTimes(1);
	expect(parse(action.content)).toEqual({ materials: { enabled: !defaults.materials.enabled }, send_shortcut: shortcut });
	expectDirty(false);
});

it("GUI 文件缺失时打开空白源码不标记修改，首次保存传递缺失版本", async () => {
	const { send } = await renderGui({ ...guiDocument(), content: null }, "desktop");
	await click("gui.jsonc");
	expect(source().defaultValue).toBe("");
	expectDirty(false);
	await inputSource("{}");
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveGuiConfig", original: null, content: "{}" });
});

it("GUI 源码保存后以新原文为基准放弃，并恢复表单的语义比较", async () => {
	const base = guiDocument();
	let stored = base.content;
	const send = vi.fn<ConfigCommand>(async (action) => {
		if (action.action !== "saveGuiConfig") throw new Error("错误的保存操作");
		expect(action.original).toBe(stored);
		stored = action.content;
	});
	function SavedView() {
		const [latest, setLatest] = useState<GuiConfigDocument>(base);
		return <GuiSettingsProvider document={latest} send={send} query={vi.fn()} disabled={false}
			refresh={async () => { setLatest(parseGuiConfig(base, stored)); }}>
			<Preferences title="桌面应用" section="desktop" />
		</GuiSettingsProvider>;
	}
	await renderSettings(<SavedView />);
	await click("gui.jsonc");
	const content = '\n// 保留格式\n{ "send_shortcut": "enter" }\n\n';
	await inputSource(content);
	await click("保存");
	expectDirty(false);
	await inputSource(base.content);
	await click("放弃");
	expect(source().defaultValue).toBe(content);
	await click("表单");
	await click(button("执行任务时防止空闲睡眠"));
	await click(button("执行任务时防止空闲睡眠"));
	expectDirty(false);
	await click("gui.jsonc");
	expect(source().defaultValue).toBe(content);
	await inputSource(`\n${content}`);
	await click("保存");
	expect(stored).toBe(`\n${content}`);
});

it("GUI 损坏文件可通过共享源码修复，放弃恢复原来的错误文档", async () => {
	const defaults = readGuiDefaults();
	const base: GuiConfigDocument = { state: "error", path: "gui.jsonc", content: "{", message: "文件损坏", defaults };
	const { send } = await renderGui(base, "desktop");
	send.mockRejectedValue(new Error("保存失败"));
	await click("gui.jsonc");
	await inputSource("{}\n");
	await click("表单");
	await click(button("执行任务时防止空闲睡眠"));
	await click("保存");
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "saveGuiConfig", original: "{" }));
	expectDirty(true);
	await click("放弃");
	await click("gui.jsonc");
	expect(source().defaultValue).toBe("{");
	expectDirty(false);
});

it("材质区域默认值不显示重置按钮", async () => {
	await renderGui(guiDocument("{}"), "appearance");
	await click("分区调整");
	expect(button("重置内容画布材质")).toBeNull();
});
