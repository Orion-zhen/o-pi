import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CACHE_WARMING_MODES } from "../../../../src/harness/models/requests/cache-warming-mode.ts";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import { readSnapshot } from "../read-snapshot.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";

export function settingsTests(context: () => { host: GuiClient; agentDir: string }) {
	describe("GUI 会话设置", () => {
		it("会话源码保存识别外部创建和删除的空文件", async () => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "configs/session.jsonc");
			const load = () => queryCurrent(host, { query: "settingsFile" });
			const save = (original: string | null) => dispatchCurrent(host, { action: "saveSettingsFile", original, content: "{}" });
			await unlink(file);
			const missing = await load();
			expect(missing).toBeNull();
			await writeFile(file, "");
			await expect(save(missing)).rejects.toThrow("已被修改");
			const empty = await load();
			expect(empty).toBe("");
			await unlink(file);
			await expect(save(empty)).rejects.toThrow("已被修改");
			expect(await load()).toBeNull();
		});

		it("未配置全局工具时，重载保留手动选择，直到显式保存才清除差异", async () => {
			const { host, agentDir } = context();
			const changed = () => readSnapshot(host).toolDefaultsChanged;
			expect(changed()).toBe(false);
			await dispatchCurrent(host, { action: "tool", name: "write", enabled: false });
			expect(changed()).toBe(true);
			await dispatchCurrent(host, { action: "reload" });
			expect(readSnapshot(host).modelTools).not.toContain("write");
			expect(changed()).toBe(true);
			await dispatchCurrent(host, { action: "persistTools" });
			expect(changed()).toBe(false);
			const saved = JSON.parse(await readFile(path.join(agentDir, "configs/tools.jsonc"), "utf8")).default_tools;
			expect(saved).toContain("read");
			expect(saved).toContain("$shell");
			expect(saved).not.toContain(process.platform === "win32" ? "powershell" : "bash");
			expect(saved).not.toContain("write");
		});

		it("本地项目覆盖启动工具，保存时仍与全局配置比较", async () => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "configs/tools.jsonc");
			const global = JSON.parse(await readFile(file, "utf8"));
			await writeFile(file, JSON.stringify({ ...global, default_tools: ["-write"] }));
			await writeFile(path.join(agentDir, "configs/resources.jsonc"), '{"default_project_trust":"always"}');
			const cwd = path.join(readSnapshot(host).cwd, "tool-defaults-project");
			const dir = path.join(cwd, ".pi");
			await mkdir(path.join(dir, "configs"), { recursive: true });
			const project = path.join(dir, "configs/tools.jsonc");
			await writeFile(project, '{"default_tools":["read"]}');
			await dispatchCurrent(host, { action: "workspace", path: cwd });
			expect(readSnapshot(host).modelTools).toEqual(["read"]);
			expect(readSnapshot(host).toolDefaultsChanged).toBe(true);
			await dispatchCurrent(host, { action: "persistTools" });
			expect(readSnapshot(host).toolDefaultsChanged).toBe(false);
			expect(JSON.parse(await readFile(file, "utf8")).default_tools).toEqual(["read"]);
			expect(await readFile(project, "utf8")).toBe('{"default_tools":["read"]}');
		});

		it.each(CACHE_WARMING_MODES)("缓存预热 %s 沿用会话选项并写入全局配置，新会话恢复", async (mode) => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "configs/session.jsonc");
			const before = JSON.parse(await readFile(file, "utf8"));
			const snapshot = readSnapshot(host);
			await dispatchCurrent(host, { action: "settings", ...snapshot.settings, cacheWarming: mode });
			expect(readSnapshot(host).settings.cacheWarming).toBe(mode);
			expect(JSON.parse(await readFile(file, "utf8"))).toEqual(mode === snapshot.settings.cacheWarming ? before : { ...before, cache_warming: mode });
			await dispatchCurrent(host, { action: "new" });
			expect(readSnapshot(host).settings.cacheWarming).toBe(mode);
		});
	});
}
