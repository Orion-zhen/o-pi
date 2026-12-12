import { readPreferenceSource } from "../../../../../src/harness/runtime/presentation/config/gui-validation.ts";
import { expect, it } from "vitest";
import { parse } from "jsonc-parser";
import { readGuiDefaults } from "../../../../../src/harness/runtime/host/config/preferences.ts";
import { editPreference, resetPreferences, sectionKeys, sectionChanged, preferenceSave, type ReadyGuiConfig } from "../../../../../src/gui/frontend/features/preferences/gui-settings-draft.ts";

function initial(): ReadyGuiConfig {
	const defaults = readGuiDefaults();
	return { state: "ready", path: "gui.jsonc", content: null, defaults, value: defaults };
}

it("表单修改只更新草稿，嵌套字段保留默认值", () => {
	const base = initial();
	const chat = base.defaults.font_sizes.chat === 20 ? 21 : 20;
	const draft = editPreference(base, ["font_sizes", "chat"], chat);
	expect(base.content).toBeNull();
	expect(draft.value.font_sizes).toEqual({ ...base.defaults.font_sizes, chat });
	expect(parse(draft.content)).toEqual({ font_sizes: { chat } });
	expect(sectionChanged(base.value, draft.value, "appearance")).toBe(true);
	expect(sectionChanged(base.value, draft.value, "conversation")).toBe(false);
	const restored = editPreference(draft, ["font_sizes", "chat"], undefined);
	expect(restored.value.font_sizes).toEqual(base.defaults.font_sizes);
	expect(sectionChanged(base.value, restored.value, "appearance")).toBe(false);
});

it("材质草稿保留同一区域默认字段，恢复默认只清除外观覆盖", () => {
	const base = editPreference(initial(), ["send_shortcut"], "enter");
	const canvas = editPreference(base, ["materials", "canvas", "opacity"], 82);
	const draft = editPreference(editPreference(canvas, ["materials", "sidebar", "opacity"], 55), ["materials", "floating", "blur"], 0);
	expect(draft.value.materials.canvas).toEqual({ ...base.defaults.materials.canvas, opacity: 82 });
	expect(draft.value.materials.sidebar).toEqual({ ...base.defaults.materials.sidebar, opacity: 55 });
	expect(draft.value.materials.floating).toEqual({ ...base.defaults.materials.floating, blur: 0 });
	expect(draft.value.materials.dialog).toEqual(base.defaults.materials.dialog);
	const reset = editPreference(draft, ["materials", "sidebar", "opacity"], undefined);
	expect(reset.value.materials.sidebar).toEqual(base.defaults.materials.sidebar);
	expect(reset.value.materials.floating.blur).toBe(0);
	expect(parse(preferenceSave(base, draft, base).content)).toMatchObject({ materials: { canvas: { opacity: 82 }, sidebar: { opacity: 55 }, floating: { blur: 0 } }, send_shortcut: "enter" });
	expect(resetPreferences(draft, sectionKeys.appearance).value.materials).toEqual(base.defaults.materials);
	expect(parse(resetPreferences(draft, sectionKeys.appearance).content)).toEqual({ send_shortcut: "enter" });
});

it("深浅色不透明度独立修改和重置，不相互覆盖", () => {
	const base = initial();
	const light = editPreference(base, ["materials", "canvas", "opacity"], 80);
	const dark = editPreference(light, ["materials", "canvas", "dark_opacity"], 98);
	expect(dark.value.materials.canvas).toEqual({ ...base.defaults.materials.canvas, opacity: 80, dark_opacity: 98 });
	expect(parse(dark.content)).toEqual({ materials: { canvas: { opacity: 80, dark_opacity: 98 } } });
	const reset = editPreference(dark, ["materials", "canvas", "dark_opacity"], undefined);
	expect(reset.value.materials.canvas).toEqual({ ...base.defaults.materials.canvas, opacity: 80 });
	expect(parse(reset.content)).toEqual({ materials: { canvas: { opacity: 80 } } });
});

it("一次保存多个已编辑分区，保留未编辑分区的外部修改", () => {
	const base = initial();
	const theme = base.defaults.theme === "dark" ? "light" : "dark";
	const send_shortcut = base.defaults.send_shortcut === "enter" ? "mod-enter" : "enter";
	const draft = editPreference(editPreference(base, ["theme"], theme), ["send_shortcut"], send_shortcut);
	const external = editPreference(base, ["desktop_web", "port"], 9000);
	const saved = preferenceSave(base, draft, external);
	expect(saved.original).toBe(external.content);
	expect(parse(saved.content)).toEqual({ theme, send_shortcut, desktop_web: { port: 9000 } });
});

it("保存表单保留同分区未改动的 JSONC 注释，外部分区并发修改时也保留", () => {
	const source = `{
		"theme": "dark",
		"materials": {
			// 窗口透明度
			"canvas": { "opacity": 82 }
		}
	}`;
	const base = readPreferenceSource(initial(), source);
	if (base.state !== "ready") throw new Error(base.message);
	const theme = editPreference(base, ["theme"], "light");
	expect(preferenceSave(base, theme, base).content).toBe(source.replace('"dark"', '"light"'));
	const draft = editPreference(theme, ["materials", "canvas", "opacity"], 75);
	const external = editPreference(base, ["desktop_web", "port"], 9000);
	const saved = preferenceSave(base, draft, external);
	expect(saved.content).toContain("// 窗口透明度");
	expect(parse(saved.content)).toEqual({ theme: "light", materials: { canvas: { opacity: 75 } }, desktop_web: { port: 9000 } });
});

it("编辑期间外部文件损坏，保存保留原始版本供冲突检查", () => {
	const base = initial();
	const draft = editPreference(base, ["theme"], base.defaults.theme === "dark" ? "light" : "dark");
	const external = readPreferenceSource(base, '{"theme":');
	expect(preferenceSave(base, draft, external)).toEqual({ original: base.content, content: draft.content });
});

it("同页外部修改保留原始版本用于保存冲突检查", () => {
	const base = initial();
	const draft = editPreference(base, ["theme"], base.defaults.theme === "dark" ? "light" : "dark");
	const external = editPreference(base, ["theme"], base.defaults.theme === "system" ? "light" : "system");
	expect(preferenceSave(base, draft, external).original).toBe(base.content);
});

it("恢复默认值只重置本页，不修改其它设置或缓存策略", () => {
	let base = editPreference(initial(), ["theme"], "dark");
	base = editPreference(base, ["desktop_web", "enabled"], true);
	base = editPreference(base, ["session_cache", "idle_limit"], 8);
	const draft = resetPreferences(base, sectionKeys.appearance);
	expect(draft.value.theme).toBe(base.defaults.theme);
	expect(draft.value.desktop_web.enabled).toBe(true);
	expect(draft.value.session_cache).toEqual({ ...base.defaults.session_cache, idle_limit: 8 });
	expect(parse(draft.content)).toEqual({ desktop_web: { enabled: true }, session_cache: { idle_limit: 8 } });
});
