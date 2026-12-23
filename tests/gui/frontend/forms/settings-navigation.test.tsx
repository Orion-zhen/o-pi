import { act, type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import { readGuiDefaults } from "../../../../src/host/config/preferences.ts";
import type { GlobalSend } from "../../../../src/gui/frontend/connection/connection.ts";
import { SettingsDialog } from "../../../../src/gui/frontend/app/settings/dialog.tsx";
import type { PanelDialog } from "../../../../src/gui/frontend/ui/panel-dialog.tsx";
import { TooltipProvider } from "../../../../src/gui/frontend/ui/tooltip.tsx";
import { button, click, requireButton } from "./form-fixture.ts";
import { expectSaveEnabled, input, renderSettingsRoot, source } from "./settings-fixture.tsx";
import { moduleProps } from "./config-fixture.tsx";

vi.mock("../../../../src/gui/frontend/ui/panel-dialog.tsx", () => ({
	PanelDialog: ({ children, back }: ComponentProps<typeof PanelDialog>) => <>
		{back && <button aria-label={back.label} onClick={back.onClick} />}{children}
	</>,
}));

it("紧凑设置从分类进入详情，返回后保留跨文件草稿、源码视图和全局保存校验", async () => {
	window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
	document.body.style.setProperty("--panel-compact", "1");
	vi.stubGlobal("getComputedStyle", () => document.body.style);
	const defaults = readGuiDefaults();
	const guiConfig = { state: "ready" as const, path: "gui.jsonc", content: "{}", value: defaults, defaults };
	const send = vi.fn<GlobalSend>().mockResolvedValue(undefined);
	const moduleQuery = moduleProps("autoTitle", "{}", send).query;
	await renderSettingsRoot(<TooltipProvider><SettingsDialog ref={null} session={null} guiConfig={guiConfig} dispatch={send}
		globalQuery={request => request.query === "guiConfig" ? Promise.resolve(guiConfig) : moduleQuery(request)}
		connected navigating={false} refreshGuiConfig={vi.fn()} close={vi.fn()} restoreFocus={vi.fn()} /></TooltipProvider>);
	await act(async () => vi.dynamicImportSettled());
	expect(button("磨砂材质")).toBeNull();
	expect(button("返回设置分类")).toBeNull();
	const back = () => click(requireButton("返回设置分类"));
	await click(requireButton("界面外观"));
	const material = requireButton("磨砂材质");
	await click(material);
	await back();
	expect(requireButton("界面外观").getAttribute("aria-description")).toBe("未保存");
	expectSaveEnabled(true);
	await click(requireButton("对话交互"));
	await click("auto-title.jsonc");
	const editor = source("autoTitle 全局 JSONC");
	await input("{", editor);
	await back();
	expect(requireButton("对话交互").getAttribute("aria-description")).toBe("未保存");
	expectSaveEnabled(false);
	await click(requireButton("界面外观"));
	expect(requireButton("磨砂材质")).toBe(material);
	expect(material.getAttribute("aria-checked")).toBe(String(!defaults.materials.enabled));
	expectSaveEnabled(false);
	await back();
	await click(requireButton("对话交互"));
	expect(source("autoTitle 全局 JSONC")).toBe(editor);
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
