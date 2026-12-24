import { act, type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { readGuiDefaults } from "../../../../src/host/config/preferences.ts";
import type { GlobalSend, Send } from "../../../../src/gui/frontend/connection/connection.ts";
import { SettingsDialog } from "../../../../src/gui/frontend/app/settings/dialog.tsx";
import { SessionStream, type SessionView } from "../../../../src/gui/frontend/features/sessions/session-state.ts";
import { SessionViews } from "../../../../src/gui/frontend/features/sessions/session-views.ts";
import type { PanelDialog } from "../../../../src/gui/frontend/ui/dialogs/panel-dialog.tsx";
import { TooltipProvider } from "../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { button, click, named, requireButton } from "./form-fixture.ts";
import { expectSaveEnabled, input, renderSettingsRoot, source } from "./settings-fixture.tsx";
import { moduleProps, modules } from "./config-fixture.tsx";

vi.mock("../../../../src/gui/frontend/ui/dialogs/panel-dialog.tsx", () => ({
	PanelDialog: ({ children, back }: ComponentProps<typeof PanelDialog>) => <>
		{back && <button aria-label={back.label} onClick={back.onClick} />}{children}
	</>,
}));

async function openDialog(session: SessionView | null = null) {
	window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
	document.body.style.setProperty("--panel-compact", "1");
	vi.stubGlobal("getComputedStyle", () => document.body.style);
	const defaults = readGuiDefaults();
	const guiConfig = { state: "ready" as const, path: "gui.jsonc", content: "{}", value: defaults, defaults };
	const send = vi.fn<GlobalSend>().mockResolvedValue(undefined);
	const moduleQuery = moduleProps("autoTitle", "{}", send).query;
	const globalQuery: ComponentProps<typeof SettingsDialog>["globalQuery"] = request => request.query === "guiConfig" ? Promise.resolve(guiConfig) : moduleQuery(request);
	const view = (session: SessionView | null) => renderSettingsRoot(<TooltipProvider><SettingsDialog ref={null} session={session}
		guiConfig={guiConfig} dispatch={send} globalQuery={globalQuery} workspaceQuery={vi.fn()} connected navigating={false}
		refreshGuiConfig={vi.fn()} close={vi.fn()} restoreFocus={vi.fn()} /></TooltipProvider>);
	await view(session);
	await act(async () => vi.dynamicImportSettled());
	return { send, defaults, view };
}

it("紧凑设置从分类进入详情，返回后保留跨文件草稿、源码视图和全局保存校验", async () => {
	const { send, defaults } = await openDialog();
	expect(button("磨砂材质")).toBeNull();
	expect(button("返回设置分类")).toBeNull();
	const back = () => click(requireButton("返回设置分类"));
	await click(requireButton("界面外观"));
	await click(requireButton("磨砂材质"));
	await back();
	expect(requireButton("界面外观").getAttribute("aria-description")).toBe("未保存");
	expectSaveEnabled(true);
	await click(requireButton("对话交互"));
	await click("auto-title.jsonc");
	await input("{", source("autoTitle 全局 JSONC"));
	await back();
	expect(requireButton("对话交互").getAttribute("aria-description")).toBe("未保存");
	expectSaveEnabled(false);
	await click(requireButton("界面外观"));
	expect(requireButton("磨砂材质").getAttribute("aria-checked")).toBe(String(!defaults.materials.enabled));
	await back();
	await click(requireButton("对话交互"));
	const editor = source("autoTitle 全局 JSONC");
	expect(editor.defaultValue).toBe("{");
	await input('{"max_messages":3}', editor);
	await back();
	expectSaveEnabled(true);
	await click("保存");
	expect(send).toHaveBeenCalledTimes(2);
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "saveGuiConfig" }));
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "saveModuleConfig", id: "autoTitle", content: '{"max_messages":3}' }));
	expectSaveEnabled(false);
	for (const label of ["界面外观", "对话交互"]) expect(requireButton(label).hasAttribute("aria-description")).toBe(false);
});

async function openConversation() {
	const snapshot = sessionSnapshot();
	const target = { id: snapshot.sessionId, cwd: snapshot.cwd, path: "fixture.jsonl" };
	const sessionSend = vi.fn<Send>().mockResolvedValue(undefined);
	const dialog = await openDialog({
		state: "ready", target, snapshot, stream: new SessionStream(snapshot), view: new SessionViews().open(target),
		dialogs: [], notices: [], stats: undefined, telemetry: undefined, send: sessionSend, query: vi.fn(),
	});
	await click(requireButton("对话交互"));
	return { ...dialog, sessionSend };
}

const autoTitle = modules.autoTitle.schema.properties.enabled.title;

it("对话交互的会话和自动标题草稿只计一页，放弃时同时恢复", async () => {
	await openConversation();
	await click(button("自动缩放图片"));
	await click(button(autoTitle));
	expect(document.querySelector('[role="status"][aria-label="1 个页面未保存"]')).not.toBeNull();
	await click("放弃");
	expect(requireButton("自动缩放图片").getAttribute("aria-checked")).toBe("true");
	expect(requireButton(autoTitle).getAttribute("aria-checked")).toBe(String(modules.autoTitle.defaults.enabled));
	expectSaveEnabled(false);
});

it("会话保存中取消选中会话，请求结束前仍阻止关闭", async () => {
	const { sessionSend, view } = await openConversation();
	const pending = Promise.withResolvers<void>();
	sessionSend.mockReturnValueOnce(pending.promise);
	await click(button("自动缩放图片"));
	await click("保存");
	await view(null);
	const canClose = () => window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
	expect(requireButton("对话交互").hasAttribute("aria-description")).toBe(false);
	expect(canClose()).toBe(false);
	await act(async () => pending.resolve());
	expect(canClose()).toBe(true);
});

it("批量保存中不能放弃，会话保存失败不阻止自动标题，重试只提交剩余草稿", async () => {
	const { sessionSend, send } = await openConversation();
	const failure = Promise.withResolvers<void>();
	sessionSend.mockReturnValueOnce(failure.promise);
	await click(button(autoTitle));
	await click(button("自动缩放图片"));
	await click("保存");
	expect(named("放弃")?.disabled).toBe(true);
	expect(send).not.toHaveBeenCalled();
	await act(async () => failure.reject(new Error("配置已被其他进程修改")));
	expect(document.body.textContent).toContain("未保存：会话行为：配置已被其他进程修改");
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "saveModuleConfig", id: "autoTitle" }));
	await click("保存");
	expect(send).toHaveBeenCalledOnce();
	expect(sessionSend).toHaveBeenCalledTimes(2);
	expect(sessionSend).toHaveBeenLastCalledWith({ action: "settings", changes: { "images.auto_resize": false } });
	expectSaveEnabled(false);
});
