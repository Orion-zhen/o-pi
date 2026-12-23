import {
	api, cwd, deleteSession, dispatch, events, host, openSession, refreshSessions, send, sessions, snapshot, store,
} from "../app-fixture.ts";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { describe, expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { replayEvents } from "../read-snapshot.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { expectMissing, recordEvents } from "../fixtures.ts";

describe("失效工作区与会话恢复", () => {
	it("补选启动工作区后，新客户端使用该工作区并监听外部历史", async () => {
		const gui = new AppHost();
		try {
			const client = gui.createClient();
			await gui.start(path.join(cwd, "absent")).catch(error => gui.reportStartupError(error));
			await bindRequests(client).global.dispatch({ action: "workspace", path: cwd });
			const fresh = gui.createClient();
			const replay = replayEvents(fresh);
			expect(replay.find(event => event.type === "selected")?.session).toMatchObject({ id: client.selected?.id, cwd });
			expect(replay).toContainEqual({ type: "workspaceRoot", path: cwd });
			expect(replay.some(event => event.type === "startupError")).toBe(false);
			const updates = recordEvents(fresh);
			await bindRequests(fresh).global.dispatch({ action: "sessions" });
			const file = await store({ name: "外部写入" });
			await expect.poll(() => updates.findLast(event => event.type === "sessions")?.value).toContainEqual(expect.objectContaining({ path: file }));
		} finally { await gui.dispose(); }
	});

	it.each([true, false])("JSONL 导入优先使用原目录，仅在原目录不存在时使用当前工作区：原目录存在=%s", async (exists) => {
		const original = path.join(cwd, "source");
		const file = await store({ cwd: original });
		const content = await readFile(file, "utf8");
		if (!exists) await rm(original, { recursive: true });
		await dispatch({ action: "import", content });
		expect(host.selected?.cwd).toBe(exists ? original : cwd);
		expect(host.selected?.id).not.toBe(SessionManager.open(file).getSessionId());
		expect(await readFile(file, "utf8")).toBe(content);
	});

	it("选择文件期间来源会话已被删除，导入不会落到新会话", async () => {
		const file = await store();
		await openSession(file);
		const source = api.session(snapshot().sessionId);
		const content = await readFile(file, "utf8");
		await deleteSession(file);
		const selected = snapshot().sessionId;
		await expect(source.dispatch({ action: "import", content })).rejects.toThrow("请先选择有效会话");
		expect(snapshot().sessionId).toBe(selected);
	});

	it("JSONL 导入不把普通文件当作不存在的目录", async () => {
		const file = await store();
		const header = SessionManager.open(file).getHeader();
		const selected = snapshot().sessionId;
		await expect(dispatch({ action: "import", content: JSON.stringify({ ...header, cwd: file }) })).rejects.toThrow("工作目录不是文件夹");
		expect(snapshot().sessionId).toBe(selected);
	});

	it("恢复已移除模型的历史时提示实际使用的模型", async () => {
		const file = await store({ provider: "removed" });
		await openSession(file);
		expect(events.findLast((event) => event.type === "notices")?.value).toEqual(expect.arrayContaining([
			expect.objectContaining({ type: "warning", text: expect.stringMatching(/removed\/test.*gui-fixture\/test/) }),
		]));
	});

	it("进入失效工作区并切换历史，允许重命名但阻止新消息，不重建目录", async () => {
		const missing = path.join(cwd, "missing-workspace");
		const first = await store({ cwd: missing, name: "待恢复一" });
		const second = await store({ cwd: missing, name: "待恢复二" });
		await rm(missing, { recursive: true });
		await dispatch({ action: "workspace", path: missing });
		expect(snapshot().cwd).toBe(missing);
		expect([first, second]).toContain(host.selected?.file);
		await openSession(first);
		await dispatch({ action: "rename", name: "重命名仍可用" });
		expect(snapshot().name).toBe("重命名仍可用");
		const before = await readFile(first, "utf8");
		await expect(send("不能发送")).rejects.toThrow("无法发送消息");
		expect(await readFile(first, "utf8")).toBe(before);
		await openSession(second);
		expect(snapshot().name).toBe("待恢复二");
		await expect(stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("复制完整会话后保留原文件和当前选择，副本可继续发送消息", async () => {
		const missing = path.join(cwd, "missing-workspace");
		const file = await store({ cwd: missing, name: "待恢复" });
		await rm(missing, { recursive: true });
		await openSession(file);
		const sourceId = snapshot().sessionId;
		const original = await readFile(file, "utf8");
		const entries = SessionManager.open(file).getEntries();
		await dispatch({ action: "restoreSession", path: cwd });
		expect(snapshot()).toMatchObject({ sessionId: sourceId, cwd: missing });
		expect(await readFile(file, "utf8")).toBe(original);
		await dispatch({ action: "workspace", path: cwd });
		await refreshSessions();
		const recovered = sessions()?.find((session) => session.cwd === cwd && session.title === "待恢复");
		if (!recovered) throw new Error("复制后的会话未出现在目标工作区");
		const manager = SessionManager.open(recovered.path);
		expect(manager.getSessionId()).not.toBe(sourceId);
		expect(manager.getHeader()).toMatchObject({ cwd, parentSession: file });
		expect(manager.getEntries()).toEqual(entries);
		await openSession(recovered.path);
		await send("继续读取并写入文件");
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		expect(await readFile(file, "utf8")).toBe(original);
		await expect(stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("失效工作区删除当前会话后仍可切换到其他历史", async () => {
		const missing = path.join(cwd, "missing-workspace");
		const first = await store({ cwd: missing, name: "删除此会话" });
		const second = await store({ cwd: missing, name: "保留此会话" });
		await rm(missing, { recursive: true });
		await openSession(first);
		await deleteSession(first);
		expect(snapshot().cwd).toBe(missing);
		expect(host.selected?.file).not.toBe(first);
		await openSession(second);
		expect(snapshot().name).toBe("保留此会话");
		await expectMissing(first);
		await expect(stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("目标目录在选择后被删除时，复制失败且保留原会话", async () => {
		const missing = path.join(cwd, "missing-workspace");
		const file = await store({ cwd: missing });
		await rm(missing, { recursive: true });
		await openSession(file);
		const sourceId = snapshot().sessionId;
		const original = await readFile(file, "utf8");
		const target = path.join(cwd, "removed-target");
		await mkdir(target);
		await rm(target, { recursive: true });
		await expect(dispatch({ action: "restoreSession", path: target })).rejects.toMatchObject({ code: "ENOENT" });
		expect(snapshot().sessionId).toBe(sourceId);
		expect(await readFile(file, "utf8")).toBe(original);
		await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
	});
});
