import type { ModelResponse } from "../../../helpers/model-server.ts";
import { readDialogs, readSnapshot, replayEvents } from "../read-snapshot.ts";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import * as filesystem from "../../../../src/harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { deferred } from "../../../helpers/async.ts";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import * as shellExecution from "../../../../src/harness/tools/shell/execute.ts";
import type { GuiHostEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { prompt, storeSession } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";

function replaceSudo(command: string) {
	const execute = shellExecution.executeShell;
	return vi.spyOn(shellExecution, "executeShell").mockImplementation((call, ...args) => execute({ ...call, command }, ...args));
}

export function multiSessionTests(context: () => { host: GuiClient; cwd: string; agentDir: string; setFirstTool(reply: ModelResponse): void }) {
	describe("多会话执行与客户端隔离", () => {
		it("命令正在检查工作目录时不能重载并替换命令处理器", async () => {
			const { host } = context();
			const entered = deferred<void>();
			const exists = deferred<boolean>();
			const check = vi.spyOn(filesystem, "directoryExists").mockImplementationOnce(() => { entered.resolve(); return exists.promise; });
			const command = dispatchCurrent(host, prompt("/lsp status"));
			try {
				await entered.promise;
				await expect(dispatchCurrent(host, { action: "reload" })).rejects.toThrow("等待当前操作结束");
			} finally {
				check.mockRestore();
				exists.resolve(true);
				await command;
			}
			expect(replayEvents(host).findLast(event => event.type === "notices")?.value.at(-1)?.text).toContain("LSP");
		});

		it("先到的重载阻止另一客户端同时切换模型", async () => {
			const { host } = context();
			const other = host.host.createClient(host.selected?.id);
			try {
				const results = await Promise.allSettled([
					dispatchCurrent(host, { action: "reload" }),
					dispatchCurrent(other, { action: "model", provider: "gui-fixture", id: "second" }),
				]);
				expect(results[0]).toEqual({ status: "fulfilled", value: undefined });
				expect(results[1]).toMatchObject({ status: "rejected", reason: new Error("正在处理会话操作，请稍后再试。") });
			} finally { other.close(); }
		});

		it("删除同工作区的另一会话不会重置 LSP，显式重载才应用新配置", async () => {
			const { host, agentDir } = context();
			const config = path.join(agentDir, "configs", "lsp.jsonc");
			const status = async () => {
				await dispatchCurrent(host, prompt("/lsp status"));
				return replayEvents(host).findLast(event => event.type === "notices")?.value.at(-1)?.text;
			};
			await writeFile(config, '{"enabled":false}');
			expect(await status()).toContain("LSP disabled");
			const other = host.host.createClient();
			try {
				await dispatchCurrent(other, { action: "new" });
				const slot = other.selected;
				if (!slot || slot === host.selected) throw new Error("缺少第二个活动会话");
				await writeFile(config, '{"enabled":true}');
				await other.dispatch({ action: "deleteSession", path: slot.file }, null);
				expect(await status()).toContain("LSP disabled");
				await dispatchCurrent(host, prompt("/lsp reload"));
				expect(await status()).toContain("LSP enabled");
			} finally { other.close(); }
		});

		it("重连时缓存失效也先重放目标导航，不回退到空工作区", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("保存 A"));
			const a = host.selected;
			if (!a) throw new Error("缺少初始会话");
			await dispatchCurrent(host, { action: "new" });
			SessionManager.open(a.file).appendSessionInfo("外部写入的标题");
			const reconnect = host.host.createClient(a.id);
			try {
				const events: GuiHostEvent[] = [];
				reconnect.replay((event) => events.push(event));
				expect(events.find((event) => event.type === "selected")).toEqual({ type: "selected", session: { id: a.id, cwd: a.cwd, path: a.file } });
				await reconnect.dispatch({ action: "openSession", id: a.id }, null);
				expect(readSnapshot(reconnect).name).toBe("外部写入的标题");
			} finally { reconnect.close(); }
		});

		it("A 等待审批时 B 可完成 Shell，切回只显示 A 的审批并消费一次", async () => {
			const { host: first, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const original = readSnapshot(first).sessionId;
			const task = dispatchCurrent(first, prompt("任务 A"));
			await expect.poll(() => readDialogs(first).length).toBe(1);
			const approval = readDialogs(first)[0];
			if (!approval) throw new Error("缺少审批");
			const second = first.host.createClient();
			const events: GuiHostEvent[] = [];
			second.subscribe((event) => events.push(event));
			try {
				await dispatchCurrent(second, { action: "new" });
				expect(readSnapshot(first).sessionId).toBe(original);
				expect(readDialogs(second)).toEqual([]);
				await dispatchCurrent(second, prompt("!printf independent-B"));
				expect(JSON.stringify(readSnapshot(second).messages)).toContain("independent-B");
				expect(JSON.stringify(readSnapshot(first).messages)).not.toContain("independent-B");
				expect(readDialogs(first)[0]?.id).toBe(approval.id);
				await second.dispatch({ action: "openSession", id: original }, null);
				expect(readDialogs(second)[0]?.id).toBe(approval.id);
				await dispatchCurrent(second, { action: "dialog", id: approval.id, value: "Allow once" });
				await task;
				await expect(dispatchCurrent(first, { action: "dialog", id: approval.id, value: "Allow once" })).rejects.toThrow();
				await expect.poll(() => events.filter((event) => event.type === "activity").at(-1)?.value.find((item) => item.sessionId === original))
					.toMatchObject({ state: "idle", completedAt: expect.any(Number) });
			} finally { await first.dispatch({ action: "abort" }, original); await task; second.close(); }
		});

		it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("sudo 密码只交给审批连接，关闭连接会取消重试", async () => {
			const { host, agentDir, setFirstTool } = context();
			setFirstTool({ tool: "bash", args: { command: "sudo id" } });
			await writeFile(path.join(agentDir, "configs", "shell-tools.jsonc"), '{"environment":{"inherit":false}}');
			const other = host.host.createClient(host.selected?.id);
			host.connect(() => {});
			const connection = other.connect(() => {});
			try {
				using exec = replaceSudo('test "$("$SUDO_ASKPASS")" = test-only && "$SUDO_ASKPASS"');
				const running = dispatchCurrent(host, prompt("sudo id"));
				await expect.poll(() => readDialogs(other).length).toBe(1);
				const [approval] = readDialogs(other);
				if (approval?.kind !== "shellApproval") throw new Error("缺少审批");
				expect(approval.options.map(({ value }) => value)).toEqual(["Allow once", "Deny", "Deny with instruction"]);
				await dispatchCurrent(other, { action: "dialog", id: approval.id, value: "Allow once" });
				await expect.poll(() => readDialogs(other)).toMatchObject([{ stage: { kind: "prompting" } }]);
				expect(exec.mock.calls[0]?.[0].command).toBe("exec /usr/bin/sudo -A -- id");
				const [challenge] = readDialogs(other);
				if (challenge?.kind !== "shellApproval" || challenge.stage.kind !== "prompting") throw new Error("缺少密码框");
				expect(challenge.id).toBe(approval.id);
				expect(readDialogs(host)).toEqual([]);
				await expect(dispatchCurrent(host, { action: "dialog", id: approval.id, token: challenge.stage.token, value: "wrong client" })).rejects.toThrow();
				await dispatchCurrent(other, { action: "dialog", id: approval.id, token: challenge.stage.token, value: "test-only" });
				await expect.poll(() => readDialogs(other)).toMatchObject([{ id: approval.id, stage: { kind: "prompting", retry: true } }]);
				expect(readDialogs(other)[0]).not.toHaveProperty("stage.token", challenge.stage.token);
				connection.close();
				await running;
				other.connect(() => {});
				expect(readDialogs(other)).toEqual([]);
			} finally { other.close(); }
		});

		it.skipIf(process.platform === "win32")("策略直接放行的 sudo 保留原命令，不绑定密码输入", async () => {
			const { host, agentDir, setFirstTool } = context();
			setFirstTool({ tool: "bash", args: { command: "sudo id" } });
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"ui":{"timeout_seconds":1},"tools":{"shell":{"facts":{"sudo":false}}}}');
			await writeFile(path.join(agentDir, "configs", "shell-tools.jsonc"), '{"environment":{"inherit":false}}');
			using exec = replaceSudo('test -z "$SUDO_ASKPASS"');
			await dispatchCurrent(host, prompt("sudo id"));
			expect(exec.mock.calls[0]?.[0].command).toBe("sudo id");
			expect(readDialogs(host)).toEqual([]);
		});

		it("停止 B 不取消后台 A，停止后旧审批不能恢复任务", async () => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const a = readSnapshot(host).sessionId;
			const first = dispatchCurrent(host, prompt("等待批准的 A"));
			await expect.poll(() => readDialogs(host).length).toBe(1);
			const approval = readDialogs(host)[0];
			if (!approval) throw new Error("缺少审批");
			await dispatchCurrent(host, { action: "new" });
			const b = readSnapshot(host).sessionId;
			const second = dispatchCurrent(host, prompt("!printf running-B; sleep 30"));
			try {
				await expect.poll(() => readSnapshot(host).bashOutput).toContain("running-B");
				await host.dispatch({ action: "abort" }, b);
				await second;
				await host.dispatch({ action: "openSession", id: a }, null);
				expect(readDialogs(host)[0]?.id).toBe(approval.id);
				await host.dispatch({ action: "abort" }, a);
				await first;
				await expect(host.dispatch({ action: "dialog", id: approval.id, value: "Allow once" }, a)).rejects.toThrow();
			} finally { await host.dispatch({ action: "abort" }, a); await host.dispatch({ action: "abort" }, b); await Promise.all([first, second]); }
		});

		it("并发打开同一历史共享标题，界面命令不广播到其他页面", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "共同查看" });
			const second = host.host.createClient();
			const events: GuiHostEvent[] = [];
			second.subscribe((event) => events.push(event));
			try {
				await Promise.all([host.dispatch({ action: "openSession", path: file }, null), second.dispatch({ action: "openSession", path: file }, null)]);
				await dispatchCurrent(host, { action: "rename", name: "共享标题" });
				expect(readSnapshot(second).name).toBe("共享标题");
				await dispatchCurrent(host, { action: "view", view: "system" });
				expect(events.some((event) => event.type === "panel")).toBe(false);
				await dispatchCurrent(host, { action: "new" });
				expect(second.selected?.file).toBe(file);
			} finally { second.close(); }
		});

		it("并发切换时只给胜出的扩展回调传入目标会话", async () => {
			const { host, cwd, agentDir } = context();
			const a = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "A" });
			const b = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "B" });
			for (const path of [a, b]) await host.dispatch({ action: "openSession", path }, null);
			const source = host.selected;
			if (!source) throw new Error("缺少发起会话");
			const origin = host.forSession(source);
			const called: [string, string | undefined][] = [];
			const results = await Promise.all([a, b].map(file => origin.switchSession(file, {
				withSession: async ctx => { called.push([file, ctx.sessionManager.getSessionFile()]); },
			})));
			expect(called).toEqual([[b, b]]);
			expect(results).toEqual([{ cancelled: true }, { cancelled: false }]);
		});

		it("新建等待扩展初始化时，后续的历史导航优先", async () => {
			const { host, cwd, agentDir } = context();
			const source = host.selected;
			if (!source) throw new Error("缺少发起会话");
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			const origin = host.forSession(source);
			const setup = Promise.withResolvers<void>();
			const started = Promise.withResolvers<void>();
			const withSession = vi.fn(async () => {});
			const creating = origin.newSession({ setup: () => { started.resolve(); return setup.promise; }, withSession });
			await started.promise;
			try { await origin.switchSession(file); }
			finally { setup.resolve(); }
			expect(await creating).toEqual({ cancelled: true });
			expect(host.selected?.file).toBe(file);
			expect(host.host.sessions.size).toBe(2);
			expect(withSession).not.toHaveBeenCalled();
		});

		it("扩展回调在新会话编辑草稿，并能继续导航", async () => {
			const { host } = context();
			const source = host.selected;
			if (!source) throw new Error("缺少发起会话");
			let created: string | undefined;
			await host.forSession(source).newSession({ withSession: async ctx => {
				created = ctx.sessionManager.getSessionId();
				ctx.ui.setEditorText("新会话草稿");
				await ctx.switchSession(source.file);
			} });
			expect(host.selected).toBe(source);
			if (!created) throw new Error("未进入新会话");
			expect(host.readDraft(created)).toBe("新会话草稿");
			expect(host.readDraft(source.id)).toBe("");
		});

		it("创建分支不替换另一页面仍在查看的父会话", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("父会话"));
			const snapshot = readSnapshot(host);
			const user = snapshot.entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
			if (!user) throw new Error("缺少分支起点");
			const second = host.host.createClient(snapshot.sessionId);
			try {
				await second.dispatch({ action: "openSession", id: snapshot.sessionId }, null);
				await dispatchCurrent(host, { action: "fork", entryId: user.id });
				expect(readSnapshot(host).sessionId).not.toBe(snapshot.sessionId);
				expect(readSnapshot(second).sessionId).toBe(snapshot.sessionId);
				expect(readSnapshot(second).messages).toEqual(snapshot.messages);
			} finally { second.close(); }
		});

		it("助手消息不能作为 before 起点，at 分支保留该消息", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture" });
			await host.dispatch({ action: "openSession", path: file }, null);
			const source = host.selected;
			const snapshot = readSnapshot(host);
			const reply = snapshot.entries.find((entry) => entry.messages.some((message) => message.role === "assistant"));
			if (!source || !reply) throw new Error("缺少助手消息");
			const origin = host.forSession(source);
			await expect(origin.fork(reply.id, { position: "before" })).rejects.toThrow("分支起点不是有效消息");
			expect(host.selected).toBe(source);
			await expect(origin.fork(reply.id, { position: "at" })).resolves.toEqual({ cancelled: false });
			expect(host.selected).not.toBe(source);
			expect(readSnapshot(host).messages).toEqual(snapshot.messages);
		});

		it("后台缓存的会话文件被删除后不能创建替代会话", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("保存待删除历史"));
			const original = host.selected;
			if (!original) throw new Error("缺少初始会话");
			await dispatchCurrent(host, { action: "new" });
			const current = readSnapshot(host).sessionId;
			await rm(original.file);
			await expect(host.dispatch({ action: "openSession", id: original.id }, null)).rejects.toMatchObject({ code: "ENOENT" });
			expect(readSnapshot(host).sessionId).toBe(current);
			await expect(readFile(original.file)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("缩短缓存时长后隐藏页面释放会话，恢复观察时仍有原历史和草稿", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("保存历史"));
			const before = readSnapshot(host);
			await dispatchCurrent(host, { action: "draft", text: "未发送的草稿" });
			await host.dispatch({ action: "observe", visible: false }, null);
			await host.dispatch({ action: "saveGuiConfig", original: "", content: '{"session_cache":{"idle_limit":0,"idle_seconds":0.025}}' }, null);
			await expect.poll(() => replayEvents(host).findLast(event => event.type === "snapshot")?.value).toBeNull();
			await host.dispatch({ action: "observe", visible: true }, null);
			expect(readSnapshot(host).sessionId).toBe(before.sessionId);
			expect(readSnapshot(host).messages).toEqual(before.messages);
			expect(host.readDraft(before.sessionId)).toBe("未发送的草稿");
		});

		it("缓存只保留最近一个空闲会话，较早的历史可从存储面板清理", async () => {
			const { host } = context();
			await dispatchCurrent(host, prompt("先处理的会话"));
			const first = host.selected?.file;
			await dispatchCurrent(host, { action: "new" });
			await dispatchCurrent(host, prompt("最近处理的会话"));
			const second = host.selected?.file;
			await dispatchCurrent(host, { action: "new" });
			await host.dispatch({ action: "saveGuiConfig", original: "", content: '{"session_cache":{"idle_limit":1,"idle_seconds":0.025}}' }, null);
			await expect.poll(async () => {
				const storage = await host.query({ query: "storage" }, null);
				const sessions = storage.groups.find(group => group.id === "sessions")?.entries;
				return [first, second].map(path => sessions?.find(entry => entry.path === path)?.blocked);
			}).toEqual([null, expect.stringContaining("会话已打开")]);
		});

		it("空闲会话释放后仍保留会话授权，后台等待的审批仍能响应", async () => {
			const { host, agentDir, cwd } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			await host.dispatch({ action: "saveGuiConfig", original: "", content: '{"session_cache":{"idle_limit":0,"idle_seconds":0.025}}' }, null);
			const id = readSnapshot(host).sessionId;
			const task = dispatchCurrent(host, prompt("首次写入"));
			try {
				await expect.poll(() => readDialogs(host)).toHaveLength(1);
				const [approval] = readDialogs(host);
				if (!approval) throw new Error("缺少审批");
				await dispatchCurrent(host, { action: "new" });
				await dispatchCurrent(host, prompt("!echo 后台审批不阻塞新会话"));
				await host.dispatch({ action: "openSession", id }, null);
				expect(readDialogs(host)[0]?.id).toBe(approval.id);
				await dispatchCurrent(host, { action: "dialog", id: approval.id, value: "Allow for session" });
				await task;
				await dispatchCurrent(host, { action: "scopeModels", models: ["gui-fixture/second"] });
				await host.dispatch({ action: "observe", visible: false }, null);
				await expect.poll(() => replayEvents(host).findLast(event => event.type === "snapshot")?.value).toBeNull();
				await host.dispatch({ action: "observe", visible: true }, null);
				expect(readSnapshot(host).scopedModels).toEqual(["gui-fixture/second"]);
				await rm(path.join(cwd, "output.txt"));
				await dispatchCurrent(host, prompt("相同路径再次写入"));
				expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
			} finally { await host.dispatch({ action: "abort" }, id); await task; }
		});
	});
}
