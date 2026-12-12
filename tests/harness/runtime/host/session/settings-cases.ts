import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AppClient } from "../../../../../src/harness/runtime/host/client.ts";
import { readSnapshot } from "../read-snapshot.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";

export function settingsTests(context: () => { host: AppClient; agentDir: string }) {
	describe("会话设置", () => {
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

		it("修改缓存保温后保留其他配置，新会话沿用修改", async () => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "configs/session.jsonc");
			const before = JSON.parse(await readFile(file, "utf8"));
			await dispatchCurrent(host, { action: "settings", changes: { cache_warming: "idle" } });
			expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...before, cache_warming: "idle" });
			await dispatchCurrent(host, { action: "new" });
			expect(readSnapshot(host).settings.cache_warming).toBe("idle");
		});
	});
}
