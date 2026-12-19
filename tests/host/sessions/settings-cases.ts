import { agentDir, dispatch, newSession, query, reload, snapshot, toggle } from "../app-fixture.ts";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("会话设置", () => {
	it("会话源码保存识别外部创建和删除的空文件", async () => {
		const file = path.join(agentDir, "configs/session.jsonc");
		const load = () => query({ query: "settingsFile" });
		const save = (original: string | null) => dispatch({ action: "saveSettingsFile", original, content: "{}" });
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
		const changed = () => snapshot().toolDefaultsChanged;
		expect(changed()).toBe(false);
		await toggle("write", false);
		expect(changed()).toBe(true);
		await reload();
		expect(snapshot().modelTools).not.toContain("write");
		expect(changed()).toBe(true);
		await dispatch({ action: "persistTools" });
		expect(changed()).toBe(false);
		const saved = JSON.parse(await readFile(path.join(agentDir, "configs/tools.jsonc"), "utf8")).default_tools;
		expect(saved).toContain("read");
		expect(saved).toContain("bash");
		expect(saved).not.toContain("write");
	});

	it("本地项目覆盖启动工具，保存时仍与全局配置比较", async () => {
		const file = path.join(agentDir, "configs/tools.jsonc");
		const global = JSON.parse(await readFile(file, "utf8"));
		await writeFile(file, JSON.stringify({ ...global, default_tools: ["read", "bash"] }));
		await writeFile(path.join(agentDir, "configs/resources.jsonc"), '{"default_project_trust":"always"}');
		const cwd = path.join(snapshot().cwd, "tool-defaults-project");
		const dir = path.join(cwd, ".pi");
		await mkdir(path.join(dir, "configs"), { recursive: true });
		const project = path.join(dir, "configs/tools.jsonc");
		await writeFile(project, '{"default_tools":["read"]}');
		await dispatch({ action: "workspace", path: cwd });
		expect(snapshot().modelTools).toEqual(["read"]);
		expect(snapshot().toolDefaultsChanged).toBe(true);
		await dispatch({ action: "persistTools" });
		expect(snapshot().toolDefaultsChanged).toBe(false);
		expect(JSON.parse(await readFile(file, "utf8")).default_tools).toEqual(["read"]);
		expect(await readFile(project, "utf8")).toBe('{"default_tools":["read"]}');
	});

	it("修改缓存保温后保留其他配置，新会话沿用修改", async () => {
		const file = path.join(agentDir, "configs/session.jsonc");
		const before = JSON.parse(await readFile(file, "utf8"));
		await dispatch({ action: "settings", changes: { cache_warming: "idle" } });
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...before, cache_warming: "idle" });
		await newSession();
		expect(snapshot().settings.cache_warming).toBe("idle");
	});
});
