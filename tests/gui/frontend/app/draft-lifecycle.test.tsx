import { act, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientEvent } from "../../../../src/protocol/events.ts";
import type { GuiConnection } from "../../../../src/gui/shared/protocol/connection.ts";
import { connectGui, type ConnectionStatus } from "../../../../src/gui/frontend/connection/connection.ts";
import type { Navigation } from "../../../../src/gui/frontend/app/use-gui.ts";
import { readGuiDefaults } from "../../../../src/host/config/preferences.ts";
import { modelsConfigSchema } from "../../../../src/harness/models/config/schema.ts";
import { registeredApis } from "../../../../src/harness/models/catalog/apis.ts";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { click, named, requireButton } from "../forms/form-fixture.ts";
import { expectSaveEnabled, input, renderSettingsRoot, source } from "../forms/settings-fixture.tsx";
import { modules } from "../forms/config-fixture.tsx";

vi.mock("../../../../src/gui/frontend/connection/connection.ts", async (original) => ({
	...await original<typeof import("../../../../src/gui/frontend/connection/connection.ts")>(), connectGui: vi.fn(),
}));
vi.mock("../../../../src/gui/frontend/app/sidebar/sidebar.tsx", () => ({
	Sidebar: (gui: Navigation) => <>
		<button onClick={() => gui.setPanel({ kind: "settings" })}>设置</button>
		<button aria-busy={gui.usageLoading} onClick={() => gui.openUsage(false)}>用量情况</button>
		<button onClick={() => void gui.globalSend({ action: "openSession", id: "next" })}>打开会话</button>
	</>,
}));
vi.mock("../../../../src/gui/frontend/app/inspector/session-inspector.tsx", () => ({ SessionInspector: () => null }));
vi.mock("../../../../src/gui/frontend/app/conversation/content.tsx", () => ({ SessionConversation: () => null, ConversationPlaceholder: () => null }));
vi.mock("../../../../src/gui/frontend/ui/dialogs/panel-dialog.tsx", () => ({ PanelDialog: ({ children }: { children: ReactNode }) => children }));

afterEach(() => {
	vi.useRealTimers();
	Reflect.deleteProperty(window.HTMLElement.prototype, "scrollTo");
});
const snapshot = sessionSnapshot();
const session = { id: snapshot.sessionId, cwd: snapshot.cwd, path: "fixture.jsonl" };
const next = { ...session, id: "next", path: "next.jsonl" };
const nextSnapshot = { ...snapshot, sessionId: next.id };
const editor = () => document.querySelector<HTMLTextAreaElement>(".message-editor");
const toggle = () => requireButton("自动缩放图片");
const category = () => requireButton("对话交互");

async function openApp() {
	vi.stubGlobal("localStorage", { getItem: () => null });
	vi.stubGlobal("sessionStorage", { getItem: () => null });
	window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLElement.prototype.scrollTo = vi.fn();
	const { App } = await import("../../../../src/gui/frontend/app/app.tsx");
	const defaults = readGuiDefaults();
	const guiConfig = { state: "ready" as const, path: "/gui.jsonc", content: null, defaults, value: defaults };
	const connection: GuiConnection = {
		send: async () => { throw new Error("未提供操作"); },
		query: async () => { throw new Error("未提供查询"); },
		close: vi.fn(),
	};
	const send = vi.spyOn(connection, "send").mockResolvedValue(undefined);
	const query = vi.spyOn(connection, "query").mockImplementation(async ({ value: request }) => {
		switch (request.query) {
			case "guiConfig": return guiConfig;
			case "workspaceGit": return null;
			case "workspaceFiles": case "complete": return [];
			case "moduleConfig": {
				const { schema, defaults } = request.id === "subagent" ? modules.subagent : modules.autoTitle;
				return { path: `${request.id}.jsonc`, content: "{}", schema, defaults: { ...defaults } };
			}
			case "subagentProfiles": return { warnings: [], files: [{
				source: "pi" as const, file: "worker.md", content: "---\nname: worker\ndescription: 处理任务\ntools: read\n---\n", link: false,
			}] };
			case "modelServices": return { path: "models.json", content: null, schema: modelsConfigSchema, apis: registeredApis(), sdk: {} };
			case "modelServiceProtocols": return {};
			case "settingsFile": return "{}\n";
			default: throw new Error(`未提供查询: ${request.query}`);
		}
	});
	let status: (status: ConnectionStatus) => void;
	let emit: (event: ClientEvent) => void;
	vi.mocked(connectGui).mockImplementation((onStatus, onEvent) => { status = onStatus; emit = onEvent; return connection; });
	const receive = (...events: (ConnectionStatus | ClientEvent)[]) => act(async () => {
		for (const event of events) typeof event === "string" ? status(event) : emit(event);
	});
	await renderSettingsRoot(<App />);
	await receive("connected", { type: "selected", session }, { type: "snapshot", value: snapshot });
	return { receive, send, query, guiConfig };
}

async function openSettings(tab = "对话交互") {
	const app = await openApp();
	await showSettings(tab);
	return app;
}

async function showSettings(tab: string) {
	await click("设置");
	await act(async () => vi.dynamicImportSettled());
	await selectTab(tab);
}

async function selectTab(label: string) {
	const event = new window.Event("mousedown", { bubbles: true, cancelable: true });
	Object.assign(event, { button: 0, ctrlKey: false });
	await act(async () => { requireButton(label).dispatchEvent(event); });
}

it("切换会话后可立即查询新用量，原会话的迟到结果不会覆盖新面板", async () => {
	const { receive, query } = await openApp();
	const old = Promise.withResolvers<"aborted">();
	query.mockReturnValueOnce(old.promise);
	await click("用量情况");
	expect(query).toHaveBeenCalledWith({ sessionId: session.id, value: { query: "usage" } });
	expect(named("用量情况")?.getAttribute("aria-busy")).toBe("true");
	await receive({ type: "selected", session: next }, { type: "snapshot", value: nextSnapshot });
	query.mockResolvedValueOnce({ generatedAt: new Date().toISOString(), timeZone: "UTC", providers: [] });
	await click("用量情况");
	expect(query).toHaveBeenCalledWith({ sessionId: next.id, value: { query: "usage" } });
	await act(async () => old.resolve("aborted"));
	expect(document.body.textContent).toContain("暂无已配置的套餐");
});

it("断连卸载输入区并取消命令补全，同一会话重新就绪后恢复草稿", async () => {
	const { receive, query } = await openApp();
	vi.useFakeTimers();
	await receive({ type: "editor", sessionId: session.id, mode: "replace", text: "/lsp" });
	expect(editor()?.defaultValue).toBe("/lsp");
	query.mockClear();
	await receive("disconnected");
	expect(editor()).toBeNull();
	await receive("connecting");
	await act(() => vi.advanceTimersByTimeAsync(300));
	expect(query).not.toHaveBeenCalled();
	await receive("connected", { type: "selected", session });
	expect(editor()).toBeNull();
	await receive({ type: "snapshot", value: snapshot });
	expect(editor()?.defaultValue).toBe("/lsp");
	await act(() => vi.advanceTimersByTimeAsync(250));
	expect(query).toHaveBeenCalledWith({ sessionId: session.id, value: { query: "complete", text: "/lsp" } });
});

it("工作区缺失或会话禁止提交时输入区仍保留草稿，但不能发送", async () => {
	const { receive } = await openApp();
	await receive({ type: "editor", sessionId: session.id, mode: "replace", text: "草稿" });
	expect(requireButton("发送").disabled).toBe(false);
	await receive({ type: "workspaces", value: [{ path: session.cwd, exists: false }] });
	expect(requireButton("发送").disabled).toBe(true);
	await receive({ type: "workspaces", value: [{ path: session.cwd, exists: true }] },
		{ type: "snapshot", value: { ...snapshot, canSubmit: false } });
	expect(requireButton("发送").disabled).toBe(true);
	await receive({ type: "snapshot", value: snapshot });
	expect(editor()?.defaultValue).toBe("草稿");
	expect(requireButton("发送").disabled).toBe(false);
});

it("断连保留会话表单并锁定读写，重连等到同一会话允许修改后再提交", async () => {
	const { receive, send, query } = await openSettings();
	await click(toggle());
	expectSaveEnabled(true);
	await receive("disconnected");
	expect(toggle().disabled).toBe(true);
	expect(toggle().getAttribute("aria-checked")).toBe("false");
	expect(category().getAttribute("aria-description")).toBe("未保存");
	expectSaveEnabled(false);
	await receive("connecting");
	await receive("connected", { type: "selected", session });
	expect(category().getAttribute("aria-description")).toBe("未保存");
	expectSaveEnabled(false);
	await receive({ type: "snapshot", value: { ...snapshot, running: true, canChangeSession: false } });
	expect(toggle().disabled).toBe(true);
	expectSaveEnabled(false);
	await receive({ type: "snapshot", value: snapshot });
	expectSaveEnabled(true);
	await click("保存");
	expect(send).toHaveBeenCalledWith({ sessionId: session.id, value: { action: "settings", changes: { "images.auto_resize": false } } });
	await receive("disconnected");
	expect(named("session.jsonc")?.disabled).toBe(true);
	expect(query).not.toHaveBeenCalledWith({ sessionId: session.id, value: { query: "settingsFile" } });
});

it("切换会话期间打开模型设置，等新会话就绪后再加载协议，断连时不退回内置目录", async () => {
	const { receive, query, send } = await openApp();
	await click("打开会话");
	const action = send.mock.lastCall?.[0].value;
	if (action?.action !== "openSession" || action.navigationId === undefined) throw new Error("未发起会话导航");
	await showSettings("模型服务");
	expect(named("添加服务")).toBeUndefined();
	expect(query).not.toHaveBeenCalledWith({ sessionId: session.id, value: { query: "modelServiceProtocols" } });
	await receive({ type: "selected", session: next }, { type: "snapshot", value: null });
	expect(named("添加服务")).toBeUndefined();
	expect(query).not.toHaveBeenCalledWith({ sessionId: next.id, value: { query: "modelServiceProtocols" } });
	await receive({ type: "snapshot", value: nextSnapshot }, { type: "navigationComplete", id: action.navigationId });
	expect(query).toHaveBeenCalledWith({ sessionId: next.id, value: { query: "modelServiceProtocols" } });
	expect(named("添加服务")).toBeDefined();
	query.mockClear();
	await receive("disconnected");
	expect(document.body.textContent).toContain("连接已断开，恢复后重新读取会话模型协议");
	await receive("connected", { type: "selected", session: next });
	expect(query).not.toHaveBeenCalledWith({ sessionId: next.id, value: { query: "modelServiceProtocols" } });
	await receive({ type: "snapshot", value: nextSnapshot });
	expect(query).toHaveBeenCalledWith({ sessionId: next.id, value: { query: "modelServiceProtocols" } });
	expect(named("添加服务")).toBeDefined();
});

it("断线重连保留会话源码，切换会话后只清除原会话的草稿", async () => {
	const { receive, send } = await openSettings();
	await click("session.jsonc");
	const content = '{"images":{"auto_resize":false}}\n';
	await input(content, source("设置 JSONC"));
	expectSaveEnabled(true);
	await receive("disconnected");
	expect(source("设置 JSONC").disabled).toBe(true);
	expectSaveEnabled(false);
	await receive("connected", { type: "selected", session });
	expect(source("设置 JSONC").disabled).toBe(true);
	await receive({ type: "snapshot", value: snapshot });
	expect(source("设置 JSONC").defaultValue).toBe(content);
	expectSaveEnabled(true);
	await selectTab("界面外观");
	await click(requireButton("磨砂材质"));
	await selectTab("对话交互");
	await receive({ type: "selected", session: next });
	await receive({ type: "snapshot", value: nextSnapshot });
	expect(toggle().getAttribute("aria-checked")).toBe("true");
	expect(category().hasAttribute("aria-description")).toBe(false);
	expect(requireButton("界面外观").getAttribute("aria-description")).toBe("未保存");
	await click("保存");
	expect(send).toHaveBeenCalledWith({ sessionId: null, value: expect.objectContaining({ action: "saveGuiConfig" }) });
	expect(send).not.toHaveBeenCalledWith({ sessionId: expect.anything(), value: expect.objectContaining({ action: "saveSettingsFile" }) });
});

it("保存 GUI 设置时若在读取最新版本期间断连，不再写入，重连后可重试", async () => {
	const { receive, query, send, guiConfig } = await openSettings("界面外观");
	await click(requireButton("磨砂材质"));
	const pending = Promise.withResolvers<typeof guiConfig>();
	query.mockReturnValueOnce(pending.promise);
	await click("保存");
	await receive("disconnected");
	await act(async () => pending.resolve(guiConfig));
	expect(send).not.toHaveBeenCalledWith({ sessionId: null, value: expect.objectContaining({ action: "saveGuiConfig" }) });
	await receive("connected", { type: "selected", session }, { type: "snapshot", value: snapshot });
	expectSaveEnabled(true);
	await click("保存");
	expect(send).toHaveBeenCalledWith({ sessionId: null, value: expect.objectContaining({ action: "saveGuiConfig" }) });
});

it.each(["断连", "切换会话"])("批量保存等待前一个文件时%s，不再提交原会话的排队修改", async (change) => {
	const { receive, send, query } = await openSettings("界面外观");
	await click(requireButton("磨砂材质"));
	await selectTab("对话交互");
	await click(toggle());
	const pending = Promise.withResolvers<void>();
	send.mockReturnValueOnce(pending.promise);
	await click("保存");
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: expect.objectContaining({ action: "saveGuiConfig" }) });
	query.mockClear();
	if (change === "断连") await receive("disconnected");
	else await receive({ type: "selected", session: next }, { type: "snapshot", value: nextSnapshot });
	await act(async () => pending.resolve());
	expect(send).not.toHaveBeenCalledWith({ sessionId: expect.anything(), value: expect.objectContaining({ action: "settings" }) });
	expect(document.body.textContent).toContain("未保存：会话行为");
	expect(document.querySelector('[aria-label="已保存"]')).toBeNull();
	if (change === "断连") {
		expect(query).not.toHaveBeenCalled();
		await receive("connected", { type: "selected", session }, { type: "snapshot", value: snapshot });
		expectSaveEnabled(true);
		await click("保存");
		expect(send).toHaveBeenLastCalledWith({ sessionId: session.id, value: { action: "settings", changes: { "images.auto_resize": false } } });
	}
});

it("批量保存期间锁定新增预设，不阻止已排队的预设提交", async () => {
	const { send } = await openSettings();
	await click(toggle());
	await selectTab("子代理");
	await click(requireButton("删除预设 worker"));
	const pending = Promise.withResolvers<void>();
	send.mockReturnValueOnce(pending.promise);
	await click("保存");
	expect(named("添加预设")?.disabled).toBe(true);
	await act(async () => pending.resolve());
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: expect.objectContaining({ action: "saveSubagentProfile", file: "worker.md", content: null }) });
	expect(named("添加预设")?.disabled).toBe(false);
});
