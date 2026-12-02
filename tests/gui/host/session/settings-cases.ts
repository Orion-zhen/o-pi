import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CACHE_WARMING_MODES } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import { readSnapshot } from "../read-snapshot.ts";
import { dispatchCurrent } from "../current-session.ts";

export function settingsTests(context: () => { host: GuiClient; agentDir: string }) {
	describe("GUI 会话设置", () => {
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
			const saved = JSON.parse(await readFile(path.join(agentDir, "settings.json"), "utf8")).defaultTools;
			expect(saved).toContain("read");
			expect(saved).not.toContain("write");
		});

		it("本地项目覆盖启动工具，保存时仍与全局配置比较", async () => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "settings.json");
			const global = JSON.parse(await readFile(file, "utf8"));
			await writeFile(file, JSON.stringify({ ...global, defaultProjectTrust: "always", defaultTools: ["-write"] }));
			const cwd = path.join(readSnapshot(host).cwd, "tool-defaults-project");
			const dir = path.join(cwd, ".pi");
			await mkdir(dir, { recursive: true });
			const project = path.join(dir, "settings.json");
			await writeFile(project, '{"defaultTools":["read"]}');
			await dispatchCurrent(host, { action: "workspace", path: cwd });
			expect(readSnapshot(host).modelTools).toEqual(["read"]);
			expect(readSnapshot(host).toolDefaultsChanged).toBe(true);
			await dispatchCurrent(host, { action: "persistTools" });
			expect(readSnapshot(host).toolDefaultsChanged).toBe(false);
			expect(JSON.parse(await readFile(file, "utf8")).defaultTools).toEqual(["read"]);
			expect(await readFile(project, "utf8")).toBe('{"defaultTools":["read"]}');
		});

		it.each(CACHE_WARMING_MODES)("缓存预热 %s 沿用 SDK 选项并写入全局配置，新会话恢复", async (mode) => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "settings.json");
			const before = JSON.parse(await readFile(file, "utf8"));
			const snapshot = readSnapshot(host);
			expect(snapshot.cacheWarmingModes).toEqual(CACHE_WARMING_MODES);
			await dispatchCurrent(host, { action: "settings", ...snapshot.settings, cacheWarming: mode });
			expect(readSnapshot(host).settings.cacheWarming).toBe(mode);
			expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ ...before, cacheWarming: mode });
			await dispatchCurrent(host, { action: "new" });
			expect(readSnapshot(host).settings.cacheWarming).toBe(mode);
		});
	});
}
