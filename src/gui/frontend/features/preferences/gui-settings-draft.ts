import { parse } from "jsonc-parser";
import { editJsonc } from "@/forms/config-text.ts";
import { isRecord } from "../../../../harness/platform/record.ts";
import { equalConfigValues, mergeConfigValues } from "../../../../harness/workspace/config/values.ts";
import type { GuiConfigDocument, GuiPreferences } from "../../../../harness/runtime/presentation/config/preferences.ts";

export const guiSections = ["appearance", "conversation", "desktop"] as const;
export type GuiSection = typeof guiSections[number];
export type ReadyGuiConfig = Extract<GuiConfigDocument, { state: "ready" }>;
export type ReadyGuiDraft = ReadyGuiConfig & { content: string };
export const sectionKeys = {
	appearance: ["theme", "theme_color", "fonts", "font_sizes", "materials"],
	conversation: ["send_shortcut"],
	desktop: ["open_file_links_externally", "prevent_sleep_while_running", "desktop_web"],
} as const;

export function sectionChanged(before: GuiPreferences, after: GuiPreferences, section: GuiSection): boolean {
	return sectionKeys[section].some((key) => key === "theme_color"
		? before.theme_color.toUpperCase() !== after.theme_color.toUpperCase()
		: !equalConfigValues(before[key], after[key]));
}

function formDraft(document: ReadyGuiConfig, content: string): ReadyGuiDraft {
	const overrides: unknown = parse(content);
	return { ...document, content, value: mergeConfigValues(document.defaults, overrides) as GuiPreferences };
}

export function editPreference(document: ReadyGuiConfig, path: string[], value: unknown): ReadyGuiDraft {
	return formDraft(document, editJsonc(document.content ?? "{}\n", path, value));
}

export function resetPreferences(document: ReadyGuiConfig, keys: readonly string[], parent: string[] = []): ReadyGuiDraft {
	let content = document.content ?? "{}\n";
	for (const key of keys) content = editJsonc(content, [...parent, key], undefined);
	return formDraft(document, content);
}

export function preferenceSave(base: ReadyGuiConfig, draft: ReadyGuiDraft, latest: GuiConfigDocument) {
	const conflict = { original: base.content, content: draft.content };
	if (latest.state === "error") return conflict;
	const keys = guiSections.filter((section) => sectionChanged(base.value, draft.value, section)).flatMap((section) => [...sectionKeys[section]]);
	const originalValues = parse(base.content ?? "{}") as Record<string, unknown>;
	// 只合并未编辑分区的外部修改。已编辑分区冲突时交给后端拒绝保存。
	if (latest.content !== base.content) {
		const latestValues = parse(latest.content ?? "{}") as Record<string, unknown>;
		if (keys.some((key) => JSON.stringify(originalValues[key]) !== JSON.stringify(latestValues[key]))) return conflict;
	}
	const draftValues = parse(draft.content) as Record<string, unknown>;
	let content = latest.content ?? "{}\n";
	// 只改动实际变化的字段，整段替换会丢失对象内的注释。
	function update(path: string[], before: unknown, after: unknown) {
		if (isRecord(before) && isRecord(after)) {
			for (const key of Object.keys({ ...before, ...after })) update([...path, key], before[key], after[key]);
		} else if (!equalConfigValues(before, after)) content = editJsonc(content, path, after);
	}
	for (const key of keys) update([key], originalValues[key], draftValues[key]);
	return { original: latest.content, content };
}
