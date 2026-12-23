import { parseGuiConfig } from "../../../../../src/protocol/config/parse-preferences.ts";
import { expect, it } from "vitest";
import { parse } from "jsonc-parser";
import { readGuiDefaults } from "../../../../../src/host/config/preferences.ts";
import { editPreference, resetPreferences, sectionKeys, preferenceSave, type ReadyGuiConfig } from "../../../../../src/gui/frontend/features/preferences/gui-settings-draft.ts";

function initial(): ReadyGuiConfig {
	const defaults = readGuiDefaults();
	return { state: "ready", path: "gui.jsonc", content: null, defaults, value: defaults };
}

it("材质草稿保留同一区域默认字段，恢复默认只清除外观覆盖", () => {
	const base = parseGuiConfig(initial(), '{"send_shortcut":"enter","session_cache":{"idle_limit":8}}');
	if (base.state !== "ready") throw new Error(base.message);
	const canvas = editPreference(base, ["materials", "canvas", "opacity"], 82);
	const draft = editPreference(editPreference(canvas, ["materials", "sidebar", "opacity"], 55), ["materials", "floating", "blur"], 0);
	expect(draft.value.materials.canvas).toEqual({ ...base.defaults.materials.canvas, opacity: 82 });
	const saved = preferenceSave({ base, document: draft, categories: ["appearance"] }, base);
	expect(parse(saved.content)).toMatchObject({ materials: { canvas: { opacity: 82 }, sidebar: { opacity: 55 }, floating: { blur: 0 } } });
	const reset = resetPreferences(draft, sectionKeys.appearance);
	expect(reset.value.materials).toEqual(base.defaults.materials);
	expect(parse(reset.content)).toEqual({ send_shortcut: "enter", session_cache: { idle_limit: 8 } });
});

it("深浅色不透明度独立修改和重置，不相互覆盖", () => {
	const base = initial();
	const light = editPreference(base, ["materials", "canvas", "opacity"], 80);
	const dark = editPreference(light, ["materials", "canvas", "dark_opacity"], 98);
	expect(dark.value.materials.canvas).toEqual({ ...base.defaults.materials.canvas, opacity: 80, dark_opacity: 98 });
	expect(parse(dark.content)).toEqual({ materials: { canvas: { opacity: 80, dark_opacity: 98 } } });
	const reset = resetPreferences(dark, ["dark_opacity", "blur", "saturation"], ["materials", "canvas"]);
	expect(reset.value.materials.canvas).toEqual({ ...base.defaults.materials.canvas, opacity: 80 });
	expect(parse(reset.content)).toEqual({ materials: { canvas: { opacity: 80 } } });
});

it("保存表单保留同分区未改动的 JSONC 注释，外部分区并发修改时也保留", () => {
	const source = `{
		"theme": "dark",
		"materials": {
			// 窗口透明度
			"canvas": { "opacity": 82 }
		}
	}`;
	const base = parseGuiConfig(initial(), source);
	if (base.state !== "ready") throw new Error(base.message);
	const theme = editPreference(base, ["theme"], "light");
	expect(preferenceSave({ base, document: theme, categories: ["appearance"] }, base).content).toBe(source.replace('"dark"', '"light"'));
	const draft = editPreference(theme, ["materials", "canvas", "opacity"], 75);
	const external = editPreference(base, ["desktop_web", "port"], 9000);
	const saved = preferenceSave({ base, document: draft, categories: ["appearance"] }, external);
	expect(saved.content).toContain("// 窗口透明度");
	expect(parse(saved.content)).toEqual({ theme: "light", materials: { canvas: { opacity: 75 } }, desktop_web: { port: 9000 } });
});

it.each(['{"theme":', '{"theme":"system"}'])("外部文件损坏或同页修改 %s 时保留保存冲突检查", content => {
	const base = editPreference(initial(), ["theme"], "light");
	const draft = editPreference(base, ["theme"], "dark");
	const external = parseGuiConfig(base, content);
	expect(preferenceSave({ base, document: draft, categories: ["appearance"] }, external)).toEqual({ original: base.content, content: draft.content });
});
