import {
	cwd, dispatch, events, host, newSession, openSession, refreshSessions, reload, removeWorkspace, renameSession,
	restartHost, send, sessions, snapshot, store,
} from "../app-fixture.ts";
import { readSnapshot, replayEvents } from "../read-snapshot.ts";
import { appendFile, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { locateBranch, locateTranscript } from "../../../src/client/chat/locate.ts";
import { dispatchCurrent } from "../current-session.ts";
import { expectMissing } from "../fixtures.ts";

const workspaces = () => events.findLast(event => event.type === "workspaces")?.value;

describe("工作区与自动会话信息", () => {
	it("宿主将外部新增、改名和删除推送到已连接页面", async () => {
		const file = await store({ name: "外部新增" });
		await expect.poll(sessions).toEqual([expect.objectContaining({ path: file, title: "外部新增" })]);
		await openSession(file);
		await appendFile(file, '{"type":"session_info","name":"外部改名"}\n');
		await expect.poll(sessions).toEqual([expect.objectContaining({ path: file, title: "外部改名" })]);
		await rm(file);
		await expect.poll(sessions).toEqual([]);
	});

	it("各页面的当前工作区共同决定范围，关闭页面后缩小读取范围", async () => {
		const otherCwd = path.join(cwd, "other-scope");
		const first = await store({ name: "当前历史" });
		const second = await store({ cwd: otherCwd, name: "另一工作区" });
		const paths = () => sessions()?.map(session => session.path).sort();
		const inUse = () => workspaces()?.filter(item => item.inUse).map(item => item.path);
		await refreshSessions();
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
		const child = path.join(cwd, "子目录");
		await mkdir(child);
		await symlink(child, path.join(cwd, "链接"), "dir");
		await symlink(path.join(cwd, "missing"), path.join(cwd, "失效链接"));
		const listing = await host.query({ query: "directories", path: cwd }, null);
		expect(listing).toMatchObject({ path: await realpath(cwd), parent: path.dirname(await realpath(cwd)) });
		expect(listing.children.map((child) => child.name).sort()).toEqual(["子目录", "链接"].sort());
		await dispatch({ action: "workspace", path: child });
		expect(replayEvents(host).find((event) => event.type === "workspaceRoot")).toEqual({ type: "workspaceRoot", path: cwd });
		await expect(host.query({ query: "directories", path: path.join(cwd, "input.txt") }, null)).rejects.toMatchObject({ code: "ENOTDIR" });
		expect(snapshot().cwd).toBe(child);
	});

	it("移除失效工作区删除全部会话，重启后入口不再出现", async () => {
		const missing = path.join(cwd, "失效工作区");
		const file = await store({ cwd: missing });
		const second = await store({ cwd: missing });
		const retained = await store({ name: "保留历史" });
		await rm(missing, { recursive: true });
		await refreshSessions();
		expect(workspaces()).toContainEqual(expect.objectContaining({ path: missing, exists: false }));
		await removeWorkspace(missing);
		expect(workspaces()).not.toContainEqual(expect.objectContaining({ path: missing }));
		expect(sessions()?.map((session) => session.path)).toEqual([retained]);
		await expectMissing(file);
		await expectMissing(second);
		expect(await readFile(retained, "utf8")).toContain("保留历史");
		await restartHost();
		await refreshSessions();
		expect(workspaces()).not.toContainEqual(expect.objectContaining({ path: missing }));
		await expect(dispatch({ action: "workspace", path: missing })).rejects.toThrow("工作目录不存在或不是文件夹");
	});

	it("工作区移除保护启动目录和当前目录，不删除项目文件", async () => {
		const other = path.join(cwd, "保留项目");
		await store({ cwd: other });
		const source = path.join(other, "source.ts");
		await writeFile(source, "project source\n");
		await expect(removeWorkspace(cwd)).rejects.toThrow();
		await dispatch({ action: "workspace", path: other });
		await expect(removeWorkspace(other)).rejects.toThrow();
		await expect(removeWorkspace(cwd)).rejects.toThrow();
		await dispatch({ action: "workspace", path: cwd });
		await removeWorkspace(other);
		await refreshSessions();
		expect(workspaces()).toEqual([expect.objectContaining({ path: cwd, exists: true })]);
		expect(await readFile(source, "utf8")).toBe("project source\n");
		await expect(removeWorkspace(path.join(cwd, "unknown"))).rejects.toThrow();
		expect(replayEvents(host).find((event) => event.type === "workspaces")).toEqual({ type: "workspaces", value: [expect.objectContaining({ path: cwd, exists: true })] });
	});

	it("移除工作区期间其他客户端重新选中历史时保留会话和文件", async () => {
		const other = path.join(cwd, "正在切换");
		const file = await store({ cwd: other });
		const viewer = host.host.createClient();
		try {
			await viewer.dispatch({ action: "openSession", path: file }, null);
			const id = readSnapshot(viewer).sessionId;
			await viewer.dispatch({ action: "workspace", path: cwd }, null);
			await Promise.all([
				expect(removeWorkspace(other)).rejects.toThrow("当前工作区"),
				viewer.dispatch({ action: "workspace", path: other }, null),
			]);
			expect(readSnapshot(viewer).sessionId).toBe(id);
			expect(await readFile(file, "utf8")).toContain("历史问题");
		} finally { viewer.close(); }
	});

	it("重命名未打开的历史不会切换会话，拒绝索引之外的文件", async () => {
		const file = await store({ name: "待改名" });
		const before = snapshot();
		await renameSession(file, "历史新名称");
		expect(snapshot().sessionId).toBe(before.sessionId);
		expect(snapshot().messages).toEqual(before.messages);
		expect(sessions()).toContainEqual(expect.objectContaining({ path: file, title: "历史新名称" }));
		await openSession(file);
		await renameSession(file, "当前新名称");
		expect(snapshot().name).toBe("当前新名称");
		const source = path.join(cwd, "source.jsonl");
		await writeFile(source, "project data\n");
		await expect(renameSession(source, "不允许")).rejects.toThrow();
		expect(await readFile(source, "utf8")).toBe("project data\n");
		const external = await store({ agentDir: path.join(cwd, "external-agent") });
		const linked = path.join(path.dirname(file), "linked.jsonl");
		await symlink(external, linked);
		await expect(renameSession(linked, "不允许")).rejects.toThrow();
		expect(await readFile(external, "utf8")).not.toContain("不允许");
	});

	it("prune 完成后立即标记裁剪工具，通知位于聊天记录末尾", async () => {
		await send("执行工具");
		const before = snapshot();
		expect(before.messages.some(m => m.role === "toolResult")).toBe(true);
		await send("/prune force");
		const pruned = snapshot();
		expect(pruned.messages).toEqual(before.messages.map(m => m.role === "toolResult" ? { ...m, pruned: true } : m));
		expect(events.findLast(event => event.type === "notices")?.value.at(-1)?.anchor).toBe(pruned.messages.length);
		const byId = new Map(pruned.entries.map(entry => [entry.id, entry]));
		expect(locateBranch(byId, before.leafId).messages).toEqual(before.messages);
	});

	it("会话信息在回复、标签、新建和重载后自动更新，重连获得当前数据", async () => {
		await rm(path.join(cwd, "input.txt"));
		const latest = () => events.findLast((event) => event.type === "sessionStats");
		const other = host.host.createClient(host.selected?.id);
		const telemetry = () => replayEvents(other).find((event) => event.type === "telemetry");
		await host.dispatch({ action: "observe", visible: true, report: "sessionStats" }, null);
		await other.dispatch({ action: "observe", visible: true, report: "telemetry" }, null);
		await send("执行工具");
		await expect.poll(latest).toMatchObject({
			sessionId: snapshot().sessionId,
			value: { session: { userTurns: 1 }, tools: {
				calls: 2, results: 2, successes: 1, failures: 1,
				byName: [{ name: "read", calls: 1, failures: 1, outputChars: expect.any(Number) }, { name: "write", calls: 1 }],
			} },
		});
		await expect.poll(telemetry).toMatchObject({ sessionId: snapshot().sessionId, value: { session_id: snapshot().sessionId, pending_calls: 0 } });
		expect(replayEvents(host).find((event) => event.type === "sessionStats")).toEqual(latest());
		expect(events.some(event => event.type === "telemetry")).toBe(false);
		expect(replayEvents(other).some(event => event.type === "sessionStats")).toBe(false);
		await other.dispatch({ action: "observe", visible: true }, null);
		expect(telemetry()).toBeUndefined();
		other.close();
		const user = snapshot().entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
		if (!user) throw new Error("缺少用户消息");
		await dispatch({ action: "label", entryId: user.id, label: "定位标记" });
		expect(snapshot().entries.find((entry) => entry.id === user.id)?.label).toBe("定位标记");
		await newSession();
		await reload();
		await expect.poll(latest).toMatchObject({ sessionId: snapshot().sessionId, value: { session: { userTurns: 0, sessionFile: null, totalMessages: 0 }, tools: { calls: 0, results: 0 } } });
	});

	it("压缩摘要可直接定位，已压缩的旧消息仍可只读预览", async () => {
		await send("待压缩的旧消息");
		const before = snapshot();
		const file = host.selected?.file;
		const user = before.entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
		const answer = before.entries.findLast((entry) => entry.type === "message" && entry.messages[0]?.role === "assistant");
		if (!file || !user || !answer) throw new Error("缺少持久化消息");
		await newSession();
		const manager = SessionManager.open(file);
		const summary = manager.appendCompaction({ summary: "压缩摘要", firstKeptEntryId: answer.id, tokensBefore: 100 }).id;
		await openSession(file);
		const initialSnapshot = snapshot();
		const current = locateTranscript(initialSnapshot, summary);
		expect(current.preview).toBe(false);
		expect(current.entryIds).toContain(summary);
		const old = locateTranscript(initialSnapshot, user.id);
		expect(old.preview).toBe(true);
		expect(old.entryIds).toContain(user.id);
		expect(JSON.stringify(old.messages)).toContain("待压缩的旧消息");
		expect(snapshot().leafId).toBe(summary);
	});

	it("聊天定位使用持久化条目 ID，旧分支只读预览而不改变活动分支", async () => {
		await send("第一条分支");
		const initialSnapshot = snapshot();
		const user = initialSnapshot.entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
		const answer = initialSnapshot.entries.findLast((entry) => entry.type === "message" && entry.messages[0]?.role === "assistant");
		if (!user || !answer) throw new Error("缺少消息条目");
		const active = locateTranscript(initialSnapshot, answer.id);
		expect(active.preview).toBe(false);
		expect(active.entryIds).toContain(user.id);
		expect(active.entryIds).toContain(answer.id);
		await dispatch({ action: "navigate", entryId: user.id, summarize: false });
		await send("另一条分支");
		const current = snapshot();
		const preview = locateTranscript(current, answer.id);
		expect(preview.preview).toBe(true);
		expect(preview.entryIds).toContain(answer.id);
		expect(JSON.stringify(preview.messages)).toContain("第一条分支");
		expect(JSON.stringify(preview.messages)).not.toContain("另一条分支");
		expect(snapshot().leafId).toBe(current.leafId);
		expect(locateTranscript(current, undefined).messages).toEqual(current.messages);
	});
});
