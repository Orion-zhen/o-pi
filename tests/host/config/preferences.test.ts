import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { useHostHome, recordEvents } from "../fixtures.ts";

const temp = useHostHome("opi-gui-config-", "custom-agent");
let host: ReturnType<AppHost["createClient"]>;
let file: string;
beforeEach(async () => {
	file = path.join(temp.agentDir, "configs", "gui.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	host = new AppHost().createClient();
});
afterEach(async () => { await host.host.dispose(); });

const load = () => host.query({ query: "guiConfig" }, null);
const save = (original: string | null, content: string) => host.dispatch({ action: "saveGuiConfig", original, content }, null);

it("未选择工作区也能读取默认值、保存 GUI 设置并广播，不创建会话", async () => {
	const initial = await load();
	expect(initial).toMatchObject({ path: file, content: null, state: "ready", value: initial.defaults });
	const events = recordEvents(host);
	const content = '{\n // 自定义主题\n "theme": "dark",\n "theme_color": "#AF52DE",\n "font_sizes": {"chat": 20},\n "prevent_sleep_while_running": false,\n}\n';
	await save(null, content);
	expect(await readFile(file, "utf8")).toBe(content);
	expect(events.findLast(event => event.type === "guiConfig")).toMatchObject({ value: {
		state: "ready", value: { theme: "dark", theme_color: "#AF52DE", font_sizes: { ...initial.defaults.font_sizes, chat: 20 }, prevent_sleep_while_running: false },
	} });
	expect(host.host.sessions.size).toBe(0);
});

it("材质参数按区域深度合并，保留零值与其它区域默认值", async () => {
	const initial = await load();
	const materials = { desktop: false, canvas: { opacity: 82, dark_opacity: 97, saturation: 95 }, sidebar: { opacity: 0, dark_opacity: 0, blur: 64 }, floating: { saturation: 200 }, overlay: { blur: 0 } };
	const content = JSON.stringify({ materials });
	await save(null, content);
	expect(await readFile(file, "utf8")).toBe(content);
	expect(await load()).toMatchObject({ state: "ready", value: { materials: {
		...initial.defaults.materials, desktop: false,
		canvas: { ...initial.defaults.materials.canvas, opacity: 82, dark_opacity: 97, saturation: 95 },
		sidebar: { ...initial.defaults.materials.sidebar, opacity: 0, dark_opacity: 0, blur: 64 },
		floating: { ...initial.defaults.materials.floating, saturation: 200 },
		overlay: { ...initial.defaults.materials.overlay, blur: 0 },
	} } });
});

it("字体链按用户顺序保存，未覆盖组继承默认值，空数组覆盖默认字体", async () => {
	const initial = await load();
	const ui = ["Inter", "Noto Sans SC", "Apple Color Emoji"];
	let original: string | null = null;
	for (const fonts of [ui, []]) {
		const content = JSON.stringify({ fonts: { ui: fonts } });
		await save(original, content);
		expect(await load()).toMatchObject({ state: "ready", value: { fonts: { ui: fonts, code: initial.defaults.fonts.code } } });
		original = content;
	}
});

for (const [section, title, variants] of [
	["session_cache", "修改会话回收策略时，未覆盖字段继承默认值", [{ idle_limit: 0 }, { idle_seconds: 30 }]],
	["desktop_web", "桌面 Web 访问可以指定监听地址并使用自动或固定端口", [{ host: "0.0.0.0", port: 0 }, { host: "::1", port: 19199 }]],
] as const) {
	it.each([...variants])(`${title}: %j`, async patch => {
		const { defaults } = await load();
		const content = JSON.stringify({ [section]: patch });
		await save(null, content);
		expect(await readFile(file, "utf8")).toBe(content);
		expect(await load()).toMatchObject({ state: "ready", value: { [section]: { ...defaults[section], ...patch } } });
	});
}

it("外部变更后重新读取生效，旧编辑内容不能覆盖新文件", async () => {
	await writeFile(file, '{"theme":"dark"}');
	const original = (await load()).content;
	await writeFile(file, '{"theme":"light"}');
	await expect(save(original, "{}")).rejects.toThrow();
	expect(await load()).toMatchObject({ state: "ready", value: { theme: "light" } });
});

it("GUI 配置缺失时使用默认值，零字节文件可修复，两者互换时拒绝旧版本保存", async () => {
	const missing = await load();
	await writeFile(file, "");
	await expect(save(missing.content, "{}")).rejects.toThrow("已被修改");
	const empty = await load();
	expect(empty).toMatchObject({ content: "", state: "error" });
	await unlink(file);
	await expect(save(empty.content, "{}")).rejects.toThrow("已被修改");
	expect(await load()).toEqual(missing);
});

it.each(["", '{"theme":', '{"materials":{"canvas":{"opacity":101}}}'])("非法配置可在编辑器中读取和修复，但不能保存: %s", async (content) => {
	await expect(save(null, content)).rejects.toThrow("gui.jsonc:");
	await writeFile(file, content);
	const broken = await load();
	expect(broken).toMatchObject({ state: "error", content });
	await save(content, "{}\n");
	expect(await load()).toMatchObject({ state: "ready", value: broken.defaults });
});
