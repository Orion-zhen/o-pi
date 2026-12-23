import {
	agentDir, api, cwd, dispatch, events, host, newSession, openSession, refreshSessions, reload, send, snapshot, store,
} from "../app-fixture.ts";
import { readSnapshot, replayEvents } from "../read-snapshot.ts";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { assert, describe, expect, it } from "vitest";
import { sessionList } from "../../../src/client/session-list.ts";
import { dispatchCurrent } from "../current-session.ts";
import { sessionFile, expectMissing } from "../fixtures.ts";

function rows() {
	const events = replayEvents(host);
	const activity = events.find((event) => event.type === "activity")?.value ?? [];
	const history = events.find((event) => event.type === "sessions")?.value ?? [];
	const selected = events.find(event => event.type === "selected")?.session;
	assert(selected);
	return sessionList(selected.cwd, history, activity, selected.id);
}

describe("待发送会话", () => {
	it("手动加载技能后新建清除上下文和运行状态，先移交草稿来源再删除原会话", async () => {
		const skillDir = path.join(agentDir, "skills", "oops");
		await mkdir(skillDir, { recursive: true });
		await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: oops\ndescription: Test skill\n---\nUNIQUE_SKILL_BODY\n");
		await reload();
		await send("/skill:oops");
		const previous = snapshot();
		expect(JSON.stringify(previous.messages)).toContain("UNIQUE_SKILL_BODY");
		const start = events.length;
		await newSession();
		expect(snapshot().messages).toEqual([]);
		expect(rows()).toEqual([]);
		expect(events.slice(start).filter(event => event.type === "selected" || event.type === "sessionsDeleted")).toMatchObject([
			{ type: "selected", session: { id: snapshot().sessionId }, draftFrom: previous.sessionId },
			{ type: "sessionsDeleted", ids: [previous.sessionId] },
		]);
	});
	it("选择模型后双击新建只重置一次，继承模型和草稿来源，不增加列表项或文件", async () => {
		const original = snapshot().sessionId;
		await dispatch({ action: "model", provider: "gui-fixture", id: "second" });
		const start = events.length;
		await Promise.all([newSession(), newSession()]);
		await refreshSessions();
		const current = snapshot();
		expect(current.sessionId).not.toBe(original);
		expect(current.model?.id).toBe("second");
		expect(events.slice(start).filter(event => event.type === "selected")).toMatchObject([{ draftFrom: original }]);
		expect(rows()).toEqual([]);
		await expectMissing(sessionFile(host));
		const viewer = host.host.createClient();
		try { await expect.poll(() => readSnapshot(viewer).sessionId).toBe(current.sessionId); }
		finally { viewer.close(); }
	});

	it("从历史返回新建时重置待发送会话并保留已选模型", async () => {
		const pending = snapshot().sessionId;
		await dispatch({ action: "model", provider: "gui-fixture", id: "second" });
		const file = await store({ name: "已有历史" });
		await openSession(file);
		await newSession();
		expect(snapshot().sessionId).not.toBe(pending);
		expect(snapshot().model?.id).toBe("second");
	});

	it("切换工作区后新建分别重置各自的待发送会话", async () => {
		const first = snapshot().sessionId;
		const other = path.join(cwd, "other-workspace");
		await mkdir(other);
		await dispatch({ action: "workspace", path: other });
		const second = snapshot().sessionId;
		await newSession();
		const resetSecond = snapshot().sessionId;
		expect(resetSecond).not.toBe(second);
		await dispatch({ action: "workspace", path: cwd });
		await newSession();
		expect(snapshot().sessionId).not.toBe(first);
		await dispatch({ action: "workspace", path: other });
		expect(snapshot().sessionId).toBe(resetSecond);
		expect(rows()).toEqual([]);
	});

	it("不同客户端从正式会话新建时不共享待发送配置", async () => {
		await send("!printf original");
		const id = snapshot().sessionId;
		const second = host.host.createClient(id);
		try {
			await Promise.all([newSession(), dispatchCurrent(second, { action: "new" })]);
			expect(snapshot().sessionId).not.toBe(readSnapshot(second).sessionId);
			await dispatch({ action: "model", provider: "gui-fixture", id: "second" });
			expect(readSnapshot(second).model?.id).toBe("test");
			await Promise.all([newSession(), dispatchCurrent(second, { action: "new" })]);
			expect(snapshot().model?.id).toBe("second");
			expect(readSnapshot(second).model?.id).toBe("test");
			expect(rows()).toHaveLength(1);
		} finally { second.close(); }
	});

	it("纯 Shell 会话作为未落盘活动显示，首次聊天落盘后不重复列出", async () => {
		await send("!printf shell-only");
		const id = snapshot().sessionId;
		await refreshSessions();
		expect(rows()).toMatchObject([{ target: { id }, path: null }]);
		await send("保存为真实历史");
		await refreshSessions();
		expect(rows()).toMatchObject([{ target: { id }, path: sessionFile(host) }]);
	});

	it("首条消息进入列表，从正式会话并发新建只准备一个空白页", async () => {
		const id = snapshot().sessionId;
		await send("第一条真实消息");
		await refreshSessions();
		expect(rows()).toMatchObject([{ target: { id } }]);
		const start = events.length;
		await Promise.all([newSession(), newSession()]);
		const pending = snapshot().sessionId;
		expect(events.slice(start).filter(event => event.type === "selected")).toHaveLength(1);
		expect(rows()).toMatchObject([{ target: { id } }]);
		await api.global.dispatch({ action: "openSession", id });
		await newSession();
		expect(snapshot().sessionId).not.toBe(pending);
		await send("!printf shell-message");
		await newSession();
		expect(rows()).toHaveLength(2);
	});
});
