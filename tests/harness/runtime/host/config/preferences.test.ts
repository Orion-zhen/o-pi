import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppHost } from "../../../../../src/harness/runtime/host/host.ts";
import type { HostEvent } from "../../../../../src/harness/runtime/presentation/protocol/events.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-gui-config-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR");
let host: ReturnType<AppHost["createClient"]>;
let file: string;
beforeEach(async () => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "custom-agent");
	file = path.join(process.env.PI_CODING_AGENT_DIR, "configs", "gui.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	host = new AppHost().createClient();
});
afterEach(async () => { await host.host.dispose(); });

it("未选择工作区也能读取默认值、保存 GUI 设置并广播，不创建会话", async () => {
	const initial = await host.query({ query: "guiConfig" }, null);
	expect(initial).toMatchObject({ path: file, content: null, state: "ready", value: initial.defaults });
	const events: HostEvent[] = [];
	host.subscribe((event) => events.push(event));
	const content = '{\n // 自定义主题\n "theme": "dark",\n "theme_color": "#AF52DE",\n "font_sizes": {"chat": 20},\n "prevent_sleep_while_running": false,\n}\n';
	await host.dispatch({ action: "saveGuiConfig", original: null, content }, null);
	expect(await readFile(file, "utf8")).toBe(content);
	expect(events.filter((event) => event.type === "guiConfig").at(-1)).toMatchObject({ value: {
		state: "ready", value: { theme: "dark", theme_color: "#AF52DE", font_sizes: { ...initial.defaults.font_sizes, chat: 20 }, prevent_sleep_while_running: false },
	} });
	expect(host.host.sessions.size).toBe(0);
});

it("材质参数按区域深度合并，保留零值与其它区域默认值", async () => {
	const initial = await host.query({ query: "guiConfig" }, null);
	const materials = { desktop: false, canvas: { opacity: 82, dark_opacity: 97, saturation: 95 }, sidebar: { opacity: 0, dark_opacity: 0, blur: 64 }, floating: { saturation: 200 }, overlay: { blur: 0 } };
	const content = JSON.stringify({ materials });
	await host.dispatch({ action: "saveGuiConfig", original: null, content }, null);
	expect(await readFile(file, "utf8")).toBe(content);
	expect(await host.query({ query: "guiConfig" }, null)).toMatchObject({ state: "ready", value: { materials: {
		...initial.defaults.materials, desktop: false,
		canvas: { ...initial.defaults.materials.canvas, opacity: 82, dark_opacity: 97, saturation: 95 },
		sidebar: { ...initial.defaults.materials.sidebar, opacity: 0, dark_opacity: 0, blur: 64 },
		floating: { ...initial.defaults.materials.floating, saturation: 200 },
		overlay: { ...initial.defaults.materials.overlay, blur: 0 },
	} } });
});

it("字体链按用户顺序保存，未覆盖组继承默认值，空数组覆盖默认字体", async () => {
	const initial = await host.query({ query: "guiConfig" }, null);
	const ui = ["Inter", "Noto Sans SC", "Apple Color Emoji"];
	const content = JSON.stringify({ fonts: { ui } });
	await host.dispatch({ action: "saveGuiConfig", original: null, content }, null);
	expect(await host.query({ query: "guiConfig" }, null)).toMatchObject({ state: "ready", value: {
		fonts: { ui, code: initial.defaults.fonts.code },
	} });
	await host.dispatch({ action: "saveGuiConfig", original: content, content: '{"fonts":{"ui":[]}}' }, null);
	expect(await host.query({ query: "guiConfig" }, null)).toMatchObject({ state: "ready", value: {
		fonts: { ui: [], code: initial.defaults.fonts.code },
	} });
});

it.each([
	{ idle_limit: 0 }, { idle_seconds: 30 },
])("修改会话回收策略时，未覆盖字段继承默认值: %j", async (session_cache) => {
	const { defaults } = await host.query({ query: "guiConfig" }, null);
	const content = JSON.stringify({ session_cache });
	await host.dispatch({ action: "saveGuiConfig", original: null, content }, null);
	expect(await readFile(file, "utf8")).toBe(content);
	expect(await host.query({ query: "guiConfig" }, null)).toMatchObject({
		state: "ready", value: { session_cache: { ...defaults.session_cache, ...session_cache } },
	});
});

it.each([
	{ host: "0.0.0.0", port: 0 }, { host: "::1", port: 19199 },
])("桌面 Web 访问可以指定监听地址并使用自动或固定端口: %j", async (desktop_web) => {
	const { defaults } = await host.query({ query: "guiConfig" }, null);
	const content = JSON.stringify({ desktop_web });
	await host.dispatch({ action: "saveGuiConfig", original: null, content }, null);
	expect(await readFile(file, "utf8")).toBe(content);
	expect(await host.query({ query: "guiConfig" }, null)).toMatchObject({
		state: "ready", value: { desktop_web: { ...defaults.desktop_web, ...desktop_web } },
	});
});

it("外部变更后重新读取生效，旧编辑内容不能覆盖新文件", async () => {
	await writeFile(file, '{"theme":"dark"}');
	const original = (await host.query({ query: "guiConfig" }, null)).content;
	await writeFile(file, '{"theme":"light"}');
	await expect(host.dispatch({ action: "saveGuiConfig", original, content: "{}" }, null)).rejects.toThrow();
	expect(await host.query({ query: "guiConfig" }, null)).toMatchObject({ state: "ready", value: { theme: "light" } });
});

it("GUI 配置缺失时使用默认值，零字节文件可修复，两者互换时拒绝旧版本保存", async () => {
	const missing = await host.query({ query: "guiConfig" }, null);
	await writeFile(file, "");
	await expect(host.dispatch({ action: "saveGuiConfig", original: missing.content, content: "{}" }, null)).rejects.toThrow("已被修改");
	const empty = await host.query({ query: "guiConfig" }, null);
	expect(empty).toMatchObject({ content: "", state: "error" });
	await unlink(file);
	await expect(host.dispatch({ action: "saveGuiConfig", original: empty.content, content: "{}" }, null)).rejects.toThrow("已被修改");
	expect(await host.query({ query: "guiConfig" }, null)).toEqual(missing);
});

it.each(["", '{"theme":', '{"materials":{"canvas":{"opacity":101}}}'])("非法配置可在编辑器中读取和修复，但不能保存: %s", async (content) => {
	await expect(host.dispatch({ action: "saveGuiConfig", original: null, content }, null)).rejects.toThrow("gui.jsonc:");
	await writeFile(file, content);
	const broken = await host.query({ query: "guiConfig" }, null);
	expect(broken).toMatchObject({ state: "error", content });
	await host.dispatch({ action: "saveGuiConfig", original: content, content: "{}\n" }, null);
	expect(await host.query({ query: "guiConfig" }, null)).toMatchObject({ state: "ready", value: broken.defaults });
});
