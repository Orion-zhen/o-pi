import { readSnapshot, replayEvents } from "../read-snapshot.ts";
import { appendFile, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { AppHost } from "../../../src/host/app-host.ts";
import type { AppClient } from "../../../src/host/client.ts";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { locateTranscript } from "../../../src/client/chat/locate.ts";
import { prompt, storeSession } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";

export function sidebarTests(context: () => { host: AppClient; cwd: string; agentDir: string; events: HostEvent[] }) {
	describe("工作区与自动会话信息", () => {
		it("宿主将外部新增、改名和删除推送到已连接页面", async () => {
			const { host, cwd, agentDir, events } = context();
			const latest = () => events.filter((event) => event.type === "sessions").at(-1)?.value;
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "外部新增" });
			await expect.poll(latest).toEqual([expect.objectContaining({ path: file, title: "外部新增" })]);
			await host.dispatch({ action: "openSession", path: file }, null);
			await appendFile(file, '{"type":"session_info","name":"外部改名"}\n');
			await expect.poll(latest).toEqual([expect.objectContaining({ path: file, title: "外部改名" })]);
			await rm(file);
			await expect.poll(latest).toEqual([]);
		});

		it("各页面的当前工作区共同决定范围，关闭页面后缩小读取范围", async () => {
			const { host, cwd, agentDir, events } = context();
			const otherCwd = path.join(cwd, "other-scope");
			const first = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "当前历史" });
			const second = await storeSession({ cwd: otherCwd, agentDir, provider: "gui-fixture", name: "另一工作区" });
			const paths = () => events.findLast(event => event.type === "sessions")?.value.map(session => session.path).sort();
			const inUse = () => events.findLast(event => event.type === "workspaces")?.value.filter(item => item.inUse).map(item => item.path);
			await host.dispatch({ action: "sessions" }, null);
			expect(paths()).toEqual([first]);
			const other = host.host.createClient();
			try {
				await dispatchCurrent(other, { action: "workspace", path: otherCwd });
				await expect.poll(paths).toEqual([first, second].sort());
				expect(inUse()).toEqual([cwd, otherCwd]);
			} finally { other.close(); }
			await expect.poll(paths).toEqual([first]);
			expect(inUse()).toEqual([cwd]);
		});
		it("浏览真实目录和目录链接，切换后仍重放启动目录，不返回普通文件", async () => {
			const { host, cwd } = context();
			const child = path.join(cwd, "子目录");
			await mkdir(child);
			await symlink(child, path.join(cwd, "链接"), "dir");
			await symlink(path.join(cwd, "missing"), path.join(cwd, "失效链接"));
			const listing = await host.query({ query: "directories", path: cwd }, null);
			expect(listing).toMatchObject({ path: await realpath(cwd), parent: path.dirname(await realpath(cwd)) });
			expect(listing.children.map((child) => child.name).sort()).toEqual(["子目录", "链接"].sort());
			await dispatchCurrent(host, { action: "workspace", path: child });
			expect(replayEvents(host).find((event) => event.type === "workspaceRoot")).toEqual({ type: "workspaceRoot", path: cwd });
			await expect(host.query({ query: "directories", path: path.join(cwd, "input.txt") }, null)).rejects.toMatchObject({ code: "ENOTDIR" });
			expect(readSnapshot(host).cwd).toBe(child);
		});

		it("移除失效工作区删除全部会话，重启后入口不再出现", async () => {
			const { host, cwd, agentDir, events } = context();
			const missing = path.join(cwd, "失效工作区");
			const file = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture" });
			const second = await storeSession({ cwd: missing, agentDir, provider: "gui-fixture" });
			const retained = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "保留历史" });
			await rm(missing, { recursive: true });
			await host.dispatch({ action: "sessions" }, null);
			expect(events.filter((event) => event.type === "workspaces").at(-1)?.value).toContainEqual(expect.objectContaining({ path: missing, exists: false }));
			await host.dispatch({ action: "removeWorkspace", path: missing }, null);
			expect(events.filter((event) => event.type === "workspaces").at(-1)?.value).not.toContainEqual(expect.objectContaining({ path: missing }));
			expect(events.filter((event) => event.type === "sessions").at(-1)?.value.map((session) => session.path)).toEqual([retained]);
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
			await expect(readFile(second)).rejects.toMatchObject({ code: "ENOENT" });
			expect(await readFile(retained, "utf8")).toContain("保留历史");
			await host.host.dispose();
			const restarted = new AppHost().createClient();
			const replay: HostEvent[] = [];
			restarted.subscribe((event) => replay.push(event));
			try {
				await restarted.host.start(cwd);
				await restarted.dispatch({ action: "sessions" }, null);
				expect(replay.filter((event) => event.type === "workspaces").at(-1)?.value).not.toContainEqual(expect.objectContaining({ path: missing }));
				await expect(dispatchCurrent(restarted, { action: "workspace", path: missing })).rejects.toThrow("工作目录不存在或不是文件夹");
			} finally { await restarted.host.dispose(); }
		});

		it("工作区移除保护启动目录和当前目录，不删除项目文件", async () => {
			const { host, cwd, agentDir, events } = context();
			const other = path.join(cwd, "保留项目");
			await storeSession({ cwd: other, agentDir, provider: "gui-fixture" });
			const source = path.join(other, "source.ts");
			await writeFile(source, "project source\n");
			await expect(host.dispatch({ action: "removeWorkspace", path: cwd }, null)).rejects.toThrow();
			await dispatchCurrent(host, { action: "workspace", path: other });
			await expect(host.dispatch({ action: "removeWorkspace", path: other }, null)).rejects.toThrow();
			await expect(host.dispatch({ action: "removeWorkspace", path: cwd }, null)).rejects.toThrow();
			await dispatchCurrent(host, { action: "workspace", path: cwd });
			await host.dispatch({ action: "removeWorkspace", path: other }, null);
			await host.dispatch({ action: "sessions" }, null);
			expect(events.filter((event) => event.type === "workspaces").at(-1)?.value).toEqual([expect.objectContaining({ path: cwd, exists: true })]);
			expect(await readFile(source, "utf8")).toBe("project source\n");
			await expect(host.dispatch({ action: "removeWorkspace", path: path.join(cwd, "unknown") }, null)).rejects.toThrow();
			expect(replayEvents(host).find((event) => event.type === "workspaces")).toEqual({ type: "workspaces", value: [expect.objectContaining({ path: cwd, exists: true })] });
		});

		it("移除工作区期间其他客户端重新选中历史时保留会话和文件", async () => {
			const { host, cwd, agentDir } = context();
			const other = path.join(cwd, "正在切换");
			const file = await storeSession({ cwd: other, agentDir, provider: "gui-fixture" });
			const viewer = host.host.createClient();
			try {
				await viewer.dispatch({ action: "openSession", path: file }, null);
				const id = readSnapshot(viewer).sessionId;
				await viewer.dispatch({ action: "workspace", path: cwd }, null);
				await Promise.all([
					expect(host.dispatch({ action: "removeWorkspace", path: other }, null)).rejects.toThrow("当前工作区"),
					viewer.dispatch({ action: "workspace", path: other }, null),
				]);
				expect(readSnapshot(viewer).sessionId).toBe(id);
				expect(await readFile(file, "utf8")).toContain("历史问题");
			} finally { viewer.close(); }
		});

		it("重命名未打开的历史不会切换会话，拒绝索引之外的文件", async () => {
			const { host, cwd, agentDir, events } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "待改名" });
			const before = readSnapshot(host);
			await host.dispatch({ action: "renameSession", path: file, name: "历史新名称" }, null);
			expect(readSnapshot(host).sessionId).toBe(before.sessionId);
			expect(readSnapshot(host).messages).toEqual(before.messages);
			expect(events.filter((event) => event.type === "sessions").at(-1)?.value).toContainEqual(expect.objectContaining({ path: file, title: "历史新名称" }));
			await host.dispatch({ action: "openSession", path: file }, null);
			await host.dispatch({ action: "renameSession", path: file, name: "当前新名称" }, null);
			expect(readSnapshot(host).name).toBe("当前新名称");
			const source = path.join(cwd, "source.jsonl");
			await writeFile(source, "project data\n");
			await expect(host.dispatch({ action: "renameSession", path: source, name: "不允许" }, null)).rejects.toThrow();
			expect(await readFile(source, "utf8")).toBe("project data\n");
			const external = await storeSession({ cwd, agentDir: path.join(cwd, "external-agent"), provider: "gui-fixture" });
			const linked = path.join(path.dirname(file), "linked.jsonl");
			await symlink(external, linked);
			await expect(host.dispatch({ action: "renameSession", path: linked, name: "不允许" }, null)).rejects.toThrow();
			expect(await readFile(external, "utf8")).not.toContain("不允许");
		});

		it("prune 完成后快照立即记录裁剪工具，不需新消息", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("执行工具"));
			const calls = readSnapshot(host).messages.flatMap((message) => message.role === "assistant"
				? message.content.flatMap((block) => block.type === "toolCall" ? [block.id] : []) : []);
			if (calls.length === 0) throw new Error("测试会话没有工具调用");
			await dispatchCurrent(host, prompt("/prune force"));
			const pruned = readSnapshot(host);
			expect([...locateTranscript(pruned, undefined).prunedToolCallIds]).toEqual(calls.sort());
			await dispatchCurrent(host, prompt("/prune restore"));
			const restored = readSnapshot(host);
			expect([...locateTranscript(restored, undefined).prunedToolCallIds]).toEqual([]);
			const checkpoint = pruned.entries.findLast((entry) => entry.prunedToolCallIds !== undefined)?.id;
			if (!checkpoint) throw new Error("缺少裁剪记录");
			expect([...locateTranscript(restored, checkpoint).prunedToolCallIds]).toEqual(calls.sort());
		});

		it("会话信息在回复、标签、新建和重载后自动更新，重连获得当前数据", async () => {
			const { host, cwd, events } = context();
			await rm(path.join(cwd, "input.txt"));
			const latest = () => events.findLast((event) => event.type === "sessionStats");
			const other = host.host.createClient(host.selected?.id);
			const telemetry = () => replayEvents(other).find((event) => event.type === "telemetry");
			await host.dispatch({ action: "observe", visible: true, report: "sessionStats" }, null);
			await other.dispatch({ action: "observe", visible: true, report: "telemetry" }, null);
			await dispatchCurrent(host, prompt("执行工具"));
			await expect.poll(latest).toMatchObject({
				sessionId: readSnapshot(host).sessionId,
				value: { session: { userTurns: 1 }, tools: {
					calls: 2, results: 2, successes: 1, failures: 1,
					byName: [{ name: "read", calls: 1, failures: 1, outputChars: expect.any(Number) }, { name: "write", calls: 1 }],
				} },
			});
			await expect.poll(telemetry).toMatchObject({ sessionId: readSnapshot(host).sessionId, value: { session_id: readSnapshot(host).sessionId, pending_calls: 0 } });
			expect(replayEvents(host).find((event) => event.type === "sessionStats")).toEqual(latest());
			expect(events.some(event => event.type === "telemetry")).toBe(false);
			expect(replayEvents(other).some(event => event.type === "sessionStats")).toBe(false);
			await other.dispatch({ action: "observe", visible: true }, null);
			expect(telemetry()).toBeUndefined();
			other.close();
			const user = readSnapshot(host).entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
			if (!user) throw new Error("缺少用户消息");
			await dispatchCurrent(host, { action: "label", entryId: user.id, label: "定位标记" });
			expect(readSnapshot(host).entries.find((entry) => entry.id === user.id)?.label).toBe("定位标记");
			await dispatchCurrent(host, { action: "new" });
			await dispatchCurrent(host, { action: "reload" });
			await expect.poll(latest).toMatchObject({ sessionId: readSnapshot(host).sessionId, value: { session: { userTurns: 0, sessionFile: null, totalMessages: 0 }, tools: { calls: 0, results: 0 } } });
		});

		it("压缩摘要可直接定位，已压缩的旧消息仍可只读预览", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("待压缩的旧消息"));
			const before = readSnapshot(host);
			const file = host.selected?.file;
			const user = before.entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
			const answer = before.entries.findLast((entry) => entry.type === "message" && entry.messages[0]?.role === "assistant");
			if (!file || !user || !answer) throw new Error("缺少持久化消息");
			await dispatchCurrent(host, { action: "new" });
			const manager = SessionManager.open(file);
			const summary = manager.appendCompaction({ summary: "压缩摘要", firstKeptEntryId: answer.id, tokensBefore: 100 }).id;
			await host.dispatch({ action: "openSession", path: file }, null);
			const snapshot = readSnapshot(host);
			const current = locateTranscript(snapshot, summary);
			expect(current.preview).toBe(false);
			expect(current.entryIds).toContain(summary);
			const old = locateTranscript(snapshot, user.id);
			expect(old.preview).toBe(true);
			expect(old.entryIds).toContain(user.id);
			expect(JSON.stringify(old.messages)).toContain("待压缩的旧消息");
			expect(readSnapshot(host).leafId).toBe(summary);
		});

		it("聊天定位使用持久化条目 ID，旧分支只读预览而不改变活动分支", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("第一条分支"));
			const snapshot = readSnapshot(host);
			const user = snapshot.entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
			const answer = snapshot.entries.findLast((entry) => entry.type === "message" && entry.messages[0]?.role === "assistant");
			if (!user || !answer) throw new Error("缺少消息条目");
			const active = locateTranscript(snapshot, answer.id);
			expect(active.preview).toBe(false);
			expect(active.entryIds).toContain(user.id);
			expect(active.entryIds).toContain(answer.id);
			await dispatchCurrent(host, { action: "navigate", entryId: user.id, summarize: false });
			await dispatchCurrent(host, prompt("另一条分支"));
			const current = readSnapshot(host);
			const preview = locateTranscript(current, answer.id);
			expect(preview.preview).toBe(true);
			expect(preview.entryIds).toContain(answer.id);
			expect(JSON.stringify(preview.messages)).toContain("第一条分支");
			expect(JSON.stringify(preview.messages)).not.toContain("另一条分支");
			expect(readSnapshot(host).leafId).toBe(current.leafId);
			expect(locateTranscript(current, undefined).messages).toEqual(current.messages);
		});
	});
}
