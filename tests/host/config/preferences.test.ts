import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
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

const load = () => bindRequests(host).global.query({ query: "guiConfig" });
const save = (original: string | null, content: string) => bindRequests(host).global.dispatch({ action: "saveGuiConfig", original, content });

it("无会话时保存 GUI 设置，向其他客户端广播合并后的配置", async () => {
	const initial = await load();
	const { defaults } = initial;
	expect(initial).toMatchObject({ path: file, content: null, state: "ready", value: defaults });
	const events = recordEvents(host.host.createClient());
	const content = `{
		// 自定义主题
		"theme": "dark",
		"materials": {"sidebar": {"opacity": 0}},
		"fonts": {"ui": []},
		"session_cache": {"idle_limit": 0},
		"desktop_web": {"host": "::1", "port": 0},
	}`;
	await save(null, content);
	expect(await readFile(file, "utf8")).toBe(content);
	expect(events.findLast(event => event.type === "guiConfig")).toMatchObject({ value: {
		state: "ready", value: {
			theme: "dark",
			materials: { sidebar: { ...defaults.materials.sidebar, opacity: 0 } },
			fonts: { ui: [], code: defaults.fonts.code },
			session_cache: { ...defaults.session_cache, idle_limit: 0 },
			desktop_web: { ...defaults.desktop_web, host: "::1", port: 0 },
		},
	} });
});

it("外部变更后重新读取生效，旧编辑内容不能覆盖新文件", async () => {
	await writeFile(file, '{"theme":"dark"}');
	const original = (await load()).content;
	await writeFile(file, '{"theme":"light"}');
	await expect(save(original, "{}")).rejects.toThrow("已被修改");
	expect(await load()).toMatchObject({ state: "ready", value: { theme: "light" } });
});

it("文件缺失与零字节是不同版本，互换时拒绝旧版本保存", async () => {
	const missing = await load();
	await writeFile(file, "");
	await expect(save(missing.content, "{}")).rejects.toThrow("已被修改");
	const empty = await load();
	expect(empty).toMatchObject({ content: "", state: "error" });
	await unlink(file);
	await expect(save(empty.content, "{}")).rejects.toThrow("已被修改");
	expect(await load()).toEqual(missing);
});

it.each(['{"theme":', '{"materials":{"canvas":{"opacity":101}}}'])("损坏的 GUI 配置保留原文供修复: %s", async (content) => {
	await writeFile(file, content);
	const broken = await load();
	expect(broken).toMatchObject({ state: "error", content });
	await save(broken.content, "{}\n");
	expect(await load()).toMatchObject({ state: "ready", value: broken.defaults });
});
