import { mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "../../../../../src/harness/session/history/manager.ts";
import { describe, expect, it } from "vitest";
import { AppHost } from "../../../../../src/harness/runtime/host/host.ts";
import type { AppClient } from "../../../../../src/harness/runtime/host/client.ts";
import type { HostEvent } from "../../../../../src/harness/runtime/presentation/protocol/events.ts";
import { prompt, storeSession } from "../../../../helpers/session-fixture.ts";
import { readSnapshot, replayEvents } from "../read-snapshot.ts";
import { dispatchCurrent } from "../current-session.ts";

export function recoveryTests(context: () => { host: AppClient; cwd: string; agentDir: string; events: HostEvent[] }) {
	describe("失效工作区与会话恢复", () => {
		it("补选启动工作区后，新客户端使用该工作区并监听外部历史", async () => {
			const { cwd, agentDir } = context();
			const gui = new AppHost();
			try {
				const client = gui.createClient();
				await gui.start(path.join(cwd, "absent")).catch(error => gui.reportStartupError(error));
				await dispatchCurrent(client, { action: "workspace", path: cwd });
				const fresh = gui.createClient();
				expect(fresh.selected).toBe(client.selected);
				expect(gui.workspaceRoot).toBe(cwd);
				expect(replayEvents(fresh).some(event => event.type === "startupError")).toBe(false);
				await gui.catalog.refresh();
				const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "外部写入" });
				await expect.poll(() => gui.catalog.value?.some(item => item.path === file)).toBe(true);
			} finally { await gui.dispose(); }
		});

		it.each([true, false])("JSONL 导入优先使用原目录，仅在原目录不存在时使用当前工作区：原目录存在=%s", async (exists) => {
			const { host, cwd, agentDir } = context();
			const original = path.join(cwd, "source");
			const file = await storeSession({ cwd: original, agentDir, provider: "gui-fixture" });
			const content = await readFile(file, "utf8");
			if (!exists) await rm(original, { recursive: true });
			await dispatchCurrent(host, { action: "import", content });
			expect(host.selected?.cwd).toBe(exists ? original : cwd);
			expect(host.selected?.id).not.toBe(SessionManager.open(file).getSessionId());
			expect(await readFile(file, "utf8")).toBe(content);
		});

		it("选择文件期间来源会话已被删除，导入不会落到新会话", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			await host.dispatch({ action: "openSession", path: file }, null);
			const source = readSnapshot(host).sessionId;
			const content = await readFile(file, "utf8");
			await host.dispatch({ action: "deleteSession", path: file }, null);
			const selected = readSnapshot(host).sessionId;
			await expect(host.dispatch({ action: "import", content }, source)).rejects.toThrow("请先选择有效会话");
			expect(readSnapshot(host).sessionId).toBe(selected);
		});

		it("JSONL 导入不把普通文件当作不存在的目录", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			const header = SessionManager.open(file).getHeader();
			const selected = host.selected;
			await expect(dispatchCurrent(host, { action: "import", content: JSON.stringify({ ...header, cwd: file }) })).rejects.toThrow("工作目录不是文件夹");
			expect(host.selected).toBe(selected);
		});

		it("恢复已移除模型的历史时提示实际使用的模型", async () => {
			const { host, cwd, agentDir, events } = context();
			const file = await storeSession({ cwd, agentDir, provider: "removed" });
			await host.dispatch({ action: "openSession", path: file }, null);
			expect(events.findLast((event) => event.type === "notices")?.value).toEqual(expect.arrayContaining([
				expect.objectContaining({ type: "warning", text: expect.stringMatching(/removed\/test.*gui-fixture\/test/) }),
			]));
		});

		it("进入失效工作区并切换历史，允许重命名但阻止新消息，不重建目录", async () => {
			const { host, cwd, agentDir } = context();
			const missing = path.join(cwd, "missing-workspace");
			const first = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture", name: "待恢复一" });
			const second = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture", name: "待恢复二" });
			await rm(missing, { recursive: true });
			await dispatchCurrent(host, { action: "workspace", path: missing });
			expect(readSnapshot(host).cwd).toBe(missing);
			expect([first, second]).toContain(host.selected?.file);
			await host.dispatch({ action: "openSession", path: first }, null);
			await dispatchCurrent(host, { action: "rename", name: "重命名仍可用" });
			expect(readSnapshot(host).name).toBe("重命名仍可用");
			const before = await readFile(first, "utf8");
			await expect(dispatchCurrent(host, prompt("不能发送"))).rejects.toThrow("无法发送消息");
			expect(await readFile(first, "utf8")).toBe(before);
			await host.dispatch({ action: "openSession", path: second }, null);
			expect(readSnapshot(host).name).toBe("待恢复二");
			await expect(stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("复制完整会话后保留原文件和当前选择，副本可继续发送消息", async () => {
			const { host, cwd, agentDir, events } = context();
			const missing = path.join(cwd, "missing-workspace");
			const file = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture", name: "待恢复" });
			await rm(missing, { recursive: true });
			await host.dispatch({ action: "openSession", path: file }, null);
			const sourceId = readSnapshot(host).sessionId;
			const original = await readFile(file, "utf8");
			const entries = SessionManager.open(file).getEntries();
			await dispatchCurrent(host, { action: "restoreSession", path: cwd });
			expect(readSnapshot(host)).toMatchObject({ sessionId: sourceId, cwd: missing });
			expect(await readFile(file, "utf8")).toBe(original);
			await host.dispatch({ action: "sessions", all: true }, null);
			const recovered = events.findLast((event) => event.type === "sessions")?.value.find((session) => session.cwd === cwd && session.title === "待恢复");
			if (!recovered) throw new Error("复制后的会话未出现在目标工作区");
			const manager = SessionManager.open(recovered.path);
			expect(manager.getSessionId()).not.toBe(sourceId);
			expect(manager.getHeader()).toMatchObject({ cwd, parentSession: file });
			expect(manager.getEntries()).toEqual(entries);
			await host.dispatch({ action: "openSession", path: recovered.path }, null);
			await dispatchCurrent(host, prompt("继续读取并写入文件"));
			expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
			expect(await readFile(file, "utf8")).toBe(original);
			await expect(stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("失效工作区删除当前会话后仍可切换到其他历史", async () => {
			const { host, cwd, agentDir } = context();
			const missing = path.join(cwd, "missing-workspace");
			const first = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture", name: "删除此会话" });
			const second = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture", name: "保留此会话" });
			await rm(missing, { recursive: true });
			await host.dispatch({ action: "openSession", path: first }, null);
			await host.dispatch({ action: "deleteSession", path: first }, null);
			expect(readSnapshot(host).cwd).toBe(missing);
			expect(host.selected?.file).not.toBe(first);
			await host.dispatch({ action: "openSession", path: second }, null);
			expect(readSnapshot(host).name).toBe("保留此会话");
			await expect(readFile(first)).rejects.toMatchObject({ code: "ENOENT" });
			await expect(stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("目标目录在选择后被删除时，复制失败且保留原会话", async () => {
			const { host, cwd, agentDir } = context();
			const missing = path.join(cwd, "missing-workspace");
			const file = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture" });
			await rm(missing, { recursive: true });
			await host.dispatch({ action: "openSession", path: file }, null);
			const sourceId = readSnapshot(host).sessionId;
			const original = await readFile(file, "utf8");
			const target = path.join(cwd, "removed-target");
			await mkdir(target);
			await rm(target, { recursive: true });
			await expect(dispatchCurrent(host, { action: "restoreSession", path: target })).rejects.toMatchObject({ code: "ENOENT" });
			expect(readSnapshot(host).sessionId).toBe(sourceId);
			expect(await readFile(file, "utf8")).toBe(original);
			await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
		});
	});
}
