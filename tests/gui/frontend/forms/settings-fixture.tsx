import { act, type ComponentProps, type ReactNode } from "react";
import { beforeEach, expect, vi, type Mock } from "vitest";
import type { ConfigCommand } from "../../../../src/gui/frontend/connection/connection.ts";
import { SettingsStateContext, useSettingsCoordinator } from "../../../../src/gui/frontend/forms/drafts.tsx";
import { SettingsActions } from "../../../../src/gui/frontend/forms/settings-controls.tsx";
import type { SourceEditor } from "../../../../src/gui/frontend/forms/source-editor.tsx";
import { TooltipProvider } from "../../../../src/gui/frontend/ui/tooltip.tsx";
import { click, named, useFormFixture } from "./form-fixture.ts";

vi.mock("../../../../src/gui/frontend/forms/source-editor.tsx", () => ({
	SourceEditor: ({ label, value, disabled, onChange }: ComponentProps<typeof SourceEditor>) =>
		<textarea aria-label={label} value={value} disabled={disabled} onInput={(event) => onChange(event.currentTarget.value)} />,
}));

export const renderSettingsRoot = useFormFixture();
beforeEach(() => vi.stubGlobal("MutationObserver", window.MutationObserver));

function SettingsView({ children }: { children: ReactNode }) {
	const state = useSettingsCoordinator();
	return <TooltipProvider><SettingsStateContext value={state}>
		{children}
		<output aria-label="未保存页面">{[...state.dirtyPages].sort().join(",")}</output>
		<SettingsActions {...state} count={state.dirtyPages.size} disabled={false} />
	</SettingsStateContext></TooltipProvider>;
}

export function renderSettings(children: ReactNode) {
	return renderSettingsRoot(<SettingsView>{children}</SettingsView>);
}

export function source(label?: string) {
	const element = document.querySelector<HTMLTextAreaElement>(label ? `textarea[aria-label="${label}"]` : "textarea");
	if (!element) throw new Error(`缺少源码编辑器 ${label ?? ""}`);
	return element;
}

export async function input(content: string, element = source()) {
	await act(async () => {
		element.value = content;
		element.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}

export function expectSaveEnabled(enabled: boolean) {
	expect(named("保存")?.disabled, "保存").toBe(!enabled);
}

export function expectSourceBlocked() {
	for (const label of ["保存", "表单"]) expect(named(label)?.disabled, label).toBe(true);
}

export async function saveConfig(send: Mock<ConfigCommand>, expected: Parameters<ConfigCommand>[0]["action"], index = 0) {
	await click("保存");
	const action = send.mock.calls[index]?.[0];
	if (action?.action !== expected || action.content === null) throw new Error(`缺少保存操作 ${expected}`);
	return { original: action.original, content: action.content };
}
