import { readDialogs, readSnapshot } from "../read-snapshot.ts";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import type { AppClient } from "../../../src/host/client.ts";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { readSessionPaths } from "../../../src/harness/session/history/catalog.ts";
import { prepareSessionDeletion } from "../../../src/harness/session/history/maintenance.ts";
import { prompt, storeSession } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";

export function historyDeletionTests(context: () => { host: AppClient; cwd: string; agentDir: string; events: HostEvent[] }) {
	describe("会话删除", () => {
		it("行内确认后直接删除共享会话，不弹窗、不删除项目文件", async () => {
			const { host, cwd, agentDir, events } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "待删除会话" });
			const retained = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "保留会话" });
			const settings = await readFile(path.join(agentDir, "configs/model.jsonc"), "utf8");
			const id = readSnapshot(host).sessionId;
			const start = events.length;
			await host.dispatch({ action: "deleteSession", path: file }, null);
			expect(events.slice(start).filter((event) => event.type === "dialogs" && event.value.length)).toEqual([]);
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
			expect(await readFile(retained, "utf8")).toContain("保留会话");
			expect(await readFile(path.join(cwd, "input.txt"), "utf8")).toBe("input\n");
			expect(await readFile(path.join(agentDir, "configs/model.jsonc"), "utf8")).toBe(settings);
			expect(readSnapshot(host).sessionId).toBe(id);
			expect(events.filter((event) => event.type === "sessions").at(-1)?.value.map((item) => item.path)).toEqual([retained]);
		});

		it("删除当前会话后进入同工作区的新会话，后续写入不会恢复已删除文件", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			await host.dispatch({ action: "openSession", path: file }, null);
			await host.dispatch({ action: "deleteSession", path: file }, null);
			expect(readSnapshot(host).cwd).toBe(cwd);
			expect(readSnapshot(host).messages).toHaveLength(0);
			await dispatchCurrent(host, prompt("读取并写入文件"));
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
			expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		});

		it("同一历史的重命名和删除串行完成，不产生相互覆盖", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "并发操作" });
			await Promise.all([
				host.dispatch({ action: "renameSession", path: file, name: "先改名" }, null),
				host.dispatch({ action: "deleteSession", path: file }, null),
			]);
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("移除工作区期间，另一客户端不能通过导入重新写入历史", async () => {
			const { host, cwd, agentDir } = context();
			const target = path.join(cwd, "正在移除");
			const file = await storeSession({ cwd: target, agentDir, provider: "gui-fixture" });
			const content = await readFile(file, "utf8");
			const other = host.host.createClient();
			const deleted = Promise.withResolvers<void>();
			other.subscribe(event => { if (event.type === "sessionsDeleted") deleted.resolve(); });
			const removal = host.dispatch({ action: "removeWorkspace", path: target }, null);
			try {
				await deleted.promise;
				await expect(dispatchCurrent(other, { action: "import", content })).rejects.toThrow("工作区正在移除");
			} finally { other.close(); await removal; }
			expect((await readSessionPaths(target)).size).toBe(0);
		});

		it("拒绝任意项目文件和未列入共享索引的删除目标", async () => {
			const { host, cwd } = context();
			const file = path.join(cwd, "project.jsonl");
			await writeFile(file, '{"project":true}\n');
			await expect(host.dispatch({ action: "deleteSession", path: file }, null)).rejects.toThrow();
			expect(await readFile(file, "utf8")).toBe('{"project":true}\n');
		});

		it.each(["directory", "file"] as const)("拒绝通过 %s 符号链接删除共享目录外的历史", async (kind) => {
			const { host, cwd, agentDir } = context();
			const external = await storeSession({ cwd, agentDir: path.join(cwd, "external-agent"), provider: "gui-fixture" });
			const directory = path.join(agentDir, "sessions", "linked");
			await mkdir(path.dirname(directory), { recursive: true });
			let linked: string;
			if (kind === "directory") {
				await symlink(path.dirname(external), directory, "dir");
				linked = path.join(directory, path.basename(external));
			} else {
				await mkdir(directory);
				linked = path.join(directory, "linked.jsonl");
				await symlink(external, linked, "file");
			}
			await expect(host.dispatch({ action: "deleteSession", path: linked }, null)).rejects.toThrow();
			expect(await readFile(external, "utf8")).toContain("历史回复");
		});

		it("批量删除准备期间任一会话被修改，整批都必须重新确认", async () => {
			const { cwd, agentDir } = context();
			const first = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			const second = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			const plan = await prepareSessionDeletion([first, second], new Set(), await readSessionPaths());
			SessionManager.open(second).appendSessionInfo("外部修改名称");
			await expect(plan.verify()).rejects.toThrow();
			expect(await readFile(first, "utf8")).toContain("历史回复");
			expect(await readFile(second, "utf8")).toContain("外部修改名称");
		});

		it("存储扫描后另一客户端打开会话，旧清理请求保留会话和文件", async () => {
			const { host, cwd, agentDir, events } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			const other = host.host.createClient();
			try {
				const scan = async () => (await other.query({ query: "storage" }, null)).groups
					.find(group => group.id === "sessions")?.entries.find(entry => entry.path === file);
				const entry = await scan();
				if (!entry || entry.blocked) throw new Error("缺少可清理的历史");
				await host.dispatch({ action: "openSession", path: file }, null);
				await expect(other.dispatch({ action: "removeStorage", ids: [entry.id] }, null)).rejects.toThrow();
				expect((await scan())?.blocked).toContain("会话已打开");
				expect(host.selected?.file).toBe(file);
				expect(events.some(event => event.type === "sessionsDeleted")).toBe(false);
				expect(await readFile(file, "utf8")).toContain("历史回复");
			} finally { other.close(); }
		});

		it("审批只保护所属会话，不阻止删除其他空闲历史", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const task = dispatchCurrent(host, prompt("读取并写入文件"));
			await expect.poll(() => readDialogs(host).length).toBe(1);
			const dialog = readDialogs(host)[0];
			if (!dialog) throw new Error("缺少工具审批");
			if (!host.selected) throw new Error("缺少待审批会话");
			await expect(host.dispatch({ action: "deleteSession", path: host.selected.file }, null)).rejects.toThrow();
			await host.dispatch({ action: "deleteSession", path: file }, null);
			await dispatchCurrent(host, { action: "dialog", id: dialog.id, value: null });
			await task;
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
		});
	});
}
