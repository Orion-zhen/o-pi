import { readSnapshot, replayEvents } from "../read-snapshot.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import type { GuiHostEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { SessionViews } from "../../../../src/gui/frontend/features/sessions/session-views.ts";
import { sessionList } from "../../../../src/gui/frontend/features/sessions/session-list.ts";
import { prompt, storeSession } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";

export function newSessionTests(context: () => { host: GuiClient; cwd: string; agentDir: string }) {
	const rows = (host: GuiClient) => {
		const events = replayEvents(host);
		const activity = events.find((event) => event.type === "activity")?.value ?? [];
		const history = events.find((event) => event.type === "sessions")?.value ?? [];
		return sessionList(history, activity.map((item) => ({ ...item, unread: false })), host.selected?.id ?? null);
	};
	describe("待发送会话", () => {
		it("手动加载技能后新建清除上下文和运行状态，保留未发送草稿", async () => {
			const { host, agentDir } = context();
			const skillDir = path.join(agentDir, "skills", "oops");
			await mkdir(skillDir, { recursive: true });
			await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: oops\ndescription: Test skill\n---\nUNIQUE_SKILL_BODY\n");
			await dispatchCurrent(host, prompt("/reload"));
			await dispatchCurrent(host, prompt("/skill:oops"));
			const previous = host.selected;
			expect(previous?.pending).toBe(true);
			expect(JSON.stringify(readSnapshot(host).messages)).toContain("UNIQUE_SKILL_BODY");
			if (!previous) throw new Error("缺少待发送会话");
			const views = new SessionViews();
			views.open({ id: previous.id, path: previous.file });
			views.writeText(previous.id, "尚未发送");
			const unsubscribe = host.subscribe(event => {
				if (event.type === "selected" && event.session) views.open(event.session, event.draftFrom);
				if (event.type === "sessionsDeleted") views.remove(event);
			});
			try { await dispatchCurrent(host, { action: "new" }); }
			finally { unsubscribe(); }
			expect(host.selected).not.toBe(previous);
			expect(host.selected?.pending).toBe(true);
			expect(readSnapshot(host).messages).toEqual([]);
			expect(views.get(readSnapshot(host).sessionId)?.draft.text).toBe("尚未发送");
			expect(views.get(previous.id)).toBeUndefined();
			expect(host.host.sessions.size).toBe(1);
		});
		it("双击新建只重置一次，不增加列表项或文件", async () => {
			const { host } = context();
			const initial = host.selected;
			await Promise.all([dispatchCurrent(host, { action: "new" }), dispatchCurrent(host, { action: "new" })]);
			await host.dispatch({ action: "sessions", all: false }, null);
			expect(host.selected).not.toBe(initial);
			expect(host.host.sessions.size).toBe(1);
			expect(rows(host)).toEqual([]);
			const file = host.selected?.file;
			if (!file) throw new Error("缺少待发送会话路径");
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("模型选择和界面命令不转为正式会话，/new 继承草稿来源", async () => {
			const { host } = context();
			const original = readSnapshot(host).sessionId;
			const selected: GuiHostEvent[] = [];
			host.subscribe(event => { if (event.type === "selected") selected.push(event); });
			await dispatchCurrent(host, { action: "model", provider: "gui-fixture", id: "second" });
			await dispatchCurrent(host, prompt("/model"));
			await dispatchCurrent(host, prompt("/new"));
			expect(selected).toMatchObject([{ draftFrom: original }]);
			expect(readSnapshot(host).model?.id).toBe("second");
			expect(rows(host)).toEqual([]);
			expect([...host.host.sessions.keys()]).toEqual([host.selected?.id]);
			expect(host.host.initial).toBe(host.selected);
		});

		it("从历史返回新建时重置待发送会话并保留已选模型", async () => {
			const { host, cwd, agentDir } = context();
			const pending = host.selected;
			await dispatchCurrent(host, { action: "model", provider: "gui-fixture", id: "second" });
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "已有历史" });
			await host.dispatch({ action: "openSession", path: file }, null);
			await dispatchCurrent(host, { action: "new" });
			expect(host.selected).not.toBe(pending);
			expect(readSnapshot(host).model?.id).toBe("second");
			expect(host.host.sessions.size).toBe(2);
		});

		it("切换工作区后新建分别重置各自的待发送会话", async () => {
			const { host, cwd } = context();
			const first = host.selected;
			const other = path.join(cwd, "other-workspace");
			await mkdir(other);
			await dispatchCurrent(host, { action: "workspace", path: other });
			const second = host.selected;
			await dispatchCurrent(host, { action: "new" });
			expect(host.selected).not.toBe(second);
			const resetSecond = host.selected;
			await dispatchCurrent(host, { action: "workspace", path: cwd });
			await dispatchCurrent(host, { action: "new" });
			expect(host.selected).not.toBe(first);
			await dispatchCurrent(host, { action: "workspace", path: other });
			expect(host.selected).toBe(resetSecond);
			expect(host.host.sessions.size).toBe(2);
			expect(rows(host)).toEqual([]);
		});

		it("不同客户端从正式会话新建时不共享待发送配置", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("!printf original"));
			const id = readSnapshot(host).sessionId;
			const second = host.host.createClient(id);
			try {
				await second.dispatch({ action: "openSession", id }, null);
				await Promise.all([dispatchCurrent(host, { action: "new" }), dispatchCurrent(second, { action: "new" })]);
				expect(host.selected).not.toBe(second.selected);
				await dispatchCurrent(host, { action: "model", provider: "gui-fixture", id: "second" });
				expect(readSnapshot(second).model?.id).toBe("test");
				await Promise.all([dispatchCurrent(host, { action: "new" }), dispatchCurrent(second, { action: "new" })]);
				expect(host.host.sessions.size).toBe(3);
				expect(rows(host)).toHaveLength(1);
			} finally { second.close(); }
		});

		it("纯 Shell 会话作为未落盘活动显示，首次聊天落盘后不重复列出", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("!printf shell-only"));
			const id = readSnapshot(host).sessionId;
			await host.dispatch({ action: "sessions", all: false }, null);
			expect(host.host.catalog.value).toEqual([]);
			expect(rows(host)).toEqual([expect.objectContaining({ target: { id }, path: null })]);
			await dispatchCurrent(host, prompt("保存为真实历史"));
			await host.dispatch({ action: "sessions", all: false }, null);
			expect(rows(host)).toEqual([expect.objectContaining({ target: { id }, path: host.selected?.file })]);
		});

		it("首条消息进入列表，从正式会话并发新建只准备一个空白页", async () => {
			const { host } = context();
			const id = readSnapshot(host).sessionId;
			await dispatchCurrent(host, prompt("第一条真实消息"));
			await host.dispatch({ action: "sessions", all: false }, null);
			expect(rows(host)).toHaveLength(1);
			expect(rows(host)[0]?.target).toEqual({ id });
			await Promise.all([dispatchCurrent(host, { action: "new" }), dispatchCurrent(host, { action: "new" })]);
			const pending = host.selected;
			expect(pending?.pending).toBe(true);
			expect(host.host.sessions.size).toBe(2);
			expect(rows(host)).toHaveLength(1);
			await host.dispatch({ action: "openSession", id }, null);
			await dispatchCurrent(host, { action: "new" });
			expect(host.selected).not.toBe(pending);
			await dispatchCurrent(host, prompt("!printf shell-message"));
			expect(rows(host)).toHaveLength(2);
			await dispatchCurrent(host, { action: "new" });
			expect(host.host.sessions.size).toBe(3);
			expect(rows(host)).toHaveLength(2);
		});
	});
}
