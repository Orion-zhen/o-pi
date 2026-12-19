import { parseGuiConfig } from "../../../../protocol/config/parse-preferences.ts";
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { ConfigCommand } from "@/connection/connection.ts";
import { useSettingsDraft } from "@/forms/drafts.tsx";
import type { GuiConfigDocument, GuiConfigDraft } from "../../../../protocol/config/preferences.ts";
import type { GlobalQuery, Query } from "../../../../protocol/queries.ts";
import { guiSections, preferenceSave, sectionChanged, type GuiSection, type ReadyGuiConfig, type ReadyGuiDraft } from "./gui-settings-draft.ts";
import { setThemePreview } from "./use-preferences.ts";

type Draft =
	| { kind: "form"; base: ReadyGuiConfig; document: ReadyGuiDraft }
	| { kind: "source"; base: GuiConfigDocument; document: GuiConfigDraft; section: GuiSection };
type GuiSettingsState = {
	latest: GuiConfigDocument;
	document: GuiConfigDocument;
	blocked: boolean;
	update: (previous: ReadyGuiConfig, next: ReadyGuiDraft) => void;
	changeSource: (content: string, section: GuiSection) => void;
};
const Context = createContext<GuiSettingsState | undefined | null>(null);
const emptyCategories: readonly GuiSection[] = [];

export function useGuiSettings() {
	const state = useContext(Context);
	if (state === null) throw new Error("GUI 设置缺少共享草稿");
	return state;
}

export function GuiSettingsProvider({ document: latest, send, query, disabled, refresh, children }: {
	document: GuiConfigDocument | undefined; send: ConfigCommand; query: Query<GlobalQuery>; disabled: boolean; refresh: () => Promise<void>; children: ReactNode;
}) {
	const [draft, setDraft] = useState<Draft & { categories: GuiSection[] }>();
	const previewTheme = draft?.document.state === "ready" ? draft.document.value.theme : undefined;
	useLayoutEffect(() => {
		setThemePreview(previewTheme);
		return () => setThemePreview(undefined);
	}, [previewTheme]);
	function edit(next: Draft) {
		const { base, document } = next;
		if (next.kind === "source" && document.content === (base.content ?? "")) return setDraft(undefined);
		const categories = guiSections.filter(section => next.kind === "source" && section === next.section
			|| base.state === "ready" && document.state === "ready" && sectionChanged(base.value, document.value, section));
		setDraft(categories.length ? { ...next, categories } : undefined);
	}
	const blocked = useSettingsDraft("gui", {
		title: "GUI 设置", categories: draft?.categories ?? emptyCategories, blocked: disabled,
		plan: draft === undefined ? { state: "clean" } : draft.document.state === "error" ? { state: "invalid" } : { state: "ready", save: async canContinue => {
			const content = draft.kind === "form"
				? preferenceSave(draft.base, draft.document, await query({ query: "guiConfig" }))
				: { original: draft.base.content, content: draft.document.content };
			if (!canContinue()) throw new Error("连接已断开");
			await send({ action: "saveGuiConfig", ...content });
			if (canContinue()) await refresh();
			setDraft(undefined);
		} },
		discard: () => setDraft(undefined),
	});
	const state: GuiSettingsState | undefined = latest && {
		latest, document: draft?.document ?? latest, blocked,
		update: (previous, document) => edit(draft?.kind === "source" ? { ...draft, document }
			: { kind: "form", base: draft?.base ?? previous, document }),
		changeSource: (content, section) => {
			const base = draft?.base ?? latest;
			edit({ kind: "source", base, document: parseGuiConfig(base, content), section });
		},
	};
	return <Context value={state}>{children}</Context>;
}
