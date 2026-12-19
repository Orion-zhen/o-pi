import {
	agentDir, askBeforeWrite, cwd, dispatch, events, host, newSession, openSession, query, reload, replies, send, snapshot,
	store, toggle,
} from "../app-fixture.ts";
import { readDialogs, readSnapshot, replayEvents } from "../read-snapshot.ts";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as filesystem from "../../../src/harness/workspace/filesystem/platform/node/native-filesystem.ts";
import * as shellExecution from "../../../src/harness/tools/shell/execute.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";
import { recordEvents, singleDialog, expectMissing } from "../fixtures.ts";

function replaceSudo(command: string) {
	const execute = shellExecution.executeShell;
	return vi.spyOn(shellExecution, "executeShell").mockImplementation((call, ...args) => execute({ ...call, command }, ...args));
}

function setIdleLimit(idle_limit: number) {
	const content = JSON.stringify({ session_cache: { idle_limit, idle_seconds: 0.025 } });
	return host.dispatch({ action: "saveGuiConfig", original: null, content }, null);
}

describe("多会话执行与客户端隔离", () => {
	it("命令正在检查工作目录时不能重载并替换命令处理器", async () => {
		const entered = Promise.withResolvers<void>();
		const exists = Promise.withResolvers<boolean>();
		const check = vi.spyOn(filesystem, "directoryExists").mockImplementationOnce(() => { entered.resolve(); return exists.promise; });
		const command = send("/lsp status");
		try {
			await entered.promise;
			await expect(reload()).rejects.toThrow("等待当前操作结束");
		} finally {
			check.mockRestore();
			exists.resolve(true);
			await command;
		}
		expect(replayEvents(host).findLast(event => event.type === "notices")?.value.at(-1)?.text).toContain("LSP");
	});

	it("先到的重载阻止另一客户端同时切换模型", async () => {
		const other = host.host.createClient(host.selected?.id);
		try {
			const results = await Promise.allSettled([
				reload(),
				dispatchCurrent(other, { action: "model", provider: "gui-fixture", id: "second" }),
			]);
			expect(results[0]).toEqual({ status: "fulfilled", value: undefined });
			expect(results[1]).toMatchObject({ status: "rejected", reason: new Error("正在处理会话操作，请稍后再试。") });
		} finally { other.close(); }
	});

	it("删除同工作区的另一会话不会重置 LSP，显式重载才应用新配置", async () => {
		const config = path.join(agentDir, "configs", "lsp.jsonc");
		const status = async () => {
			await send("/lsp status");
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
			await send("/lsp reload");
			expect(await status()).toContain("LSP enabled");
		} finally { other.close(); }
	});

	it("重连先重放导航，再读取外部修改过的同一条消息", async () => {
		await send("保存 A");
		const a = host.selected;
		if (!a) throw new Error("缺少初始会话");
		await newSession();
		await writeFile(a.file, (await readFile(a.file, "utf8")).replace("保存 A", "外部更新的问题"));
		const reconnect = host.host.createClient(a.id);
		try {
			expect(replayEvents(reconnect).find(event => event.type === "selected")?.session).toEqual({ id: a.id, cwd: a.cwd, path: a.file });
			await expect.poll(() => readSnapshot(reconnect).messages.find(message => message.role === "user")?.content)
				.toEqual([{ type: "text", text: "外部更新的问题" }]);
		} finally { reconnect.close(); }
	});

	it("A 等待审批时 B 可完成 Shell，切回只显示 A 的审批并消费一次", async () => {
		await askBeforeWrite();
		const original = snapshot().sessionId;
		const task = send("任务 A");
		const approval = await singleDialog(host);
		const second = host.host.createClient();
		const otherEvents = recordEvents(second);
		try {
			await dispatchCurrent(second, { action: "new" });
			expect(snapshot().sessionId).toBe(original);
			expect(readDialogs(second)).toEqual([]);
			await dispatchCurrent(second, prompt("!printf independent-B"));
			expect(JSON.stringify(readSnapshot(second).messages)).toContain("independent-B");
			expect(JSON.stringify(snapshot().messages)).not.toContain("independent-B");
			expect(readDialogs(host)[0]?.id).toBe(approval.id);
			await second.dispatch({ action: "openSession", id: original }, null);
			expect(readDialogs(second)[0]?.id).toBe(approval.id);
			await dispatchCurrent(second, { action: "dialog", id: approval.id, value: "Allow once" });
			await task;
			await expect(dispatch({ action: "dialog", id: approval.id, value: "Allow once" })).rejects.toThrow();
			await expect.poll(() => otherEvents.findLast(event => event.type === "activity")?.value.find((item) => item.sessionId === original))
				.toMatchObject({ state: "idle", completedAt: expect.any(Number) });
		} finally { await host.dispatch({ action: "abort" }, original); await task; second.close(); }
	});

	it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("sudo 密码只交给审批连接，关闭连接会取消重试", async () => {
		replies.firstTool = { tool: "bash", args: { command: "sudo id" } };
		await writeFile(path.join(agentDir, "configs", "shell-tools.jsonc"), '{"environment":{"inherit":false}}');
		const other = host.host.createClient(host.selected?.id);
		host.connect(() => {});
		const connection = other.connect(() => {});
		try {
			using exec = replaceSudo('test "$("$SUDO_ASKPASS")" = test-only && "$SUDO_ASKPASS"');
			const running = send("sudo id");
			const approval = await singleDialog(other);
			if (approval.kind !== "shellApproval") throw new Error("缺少审批");
			expect(approval.options.map(({ value }) => value)).toEqual(["Allow once", "Deny", "Deny with instruction"]);
			await dispatchCurrent(other, { action: "dialog", id: approval.id, value: "Allow once" });
			await expect.poll(() => readDialogs(other)).toMatchObject([{ stage: { kind: "prompting" } }]);
			expect(exec.mock.calls[0]?.[0].command).toBe("exec /usr/bin/sudo -A -- id");
			const [challenge] = readDialogs(other);
			if (challenge?.kind !== "shellApproval" || challenge.stage.kind !== "prompting") throw new Error("缺少密码框");
			expect(challenge.id).toBe(approval.id);
			expect(readDialogs(host)).toEqual([]);
			await expect(dispatch({ action: "dialog", id: approval.id, token: challenge.stage.token, value: "wrong client" })).rejects.toThrow();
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
		replies.firstTool = { tool: "bash", args: { command: "sudo id" } };
		await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"ui":{"timeout_seconds":1},"tools":{"shell":{"facts":{"sudo":false}}}}');
		await writeFile(path.join(agentDir, "configs", "shell-tools.jsonc"), '{"environment":{"inherit":false}}');
		using exec = replaceSudo('test -z "$SUDO_ASKPASS"');
		await send("sudo id");
		expect(exec.mock.calls[0]?.[0].command).toBe("sudo id");
		expect(readDialogs(host)).toEqual([]);
	});

	it("停止 B 不取消后台 A，停止后旧审批不能恢复任务", async () => {
		await askBeforeWrite();
		const a = snapshot().sessionId;
		const first = send("等待批准的 A");
		const approval = await singleDialog(host);
		await newSession();
		const b = snapshot().sessionId;
		const second = send("!printf running-B; sleep 30");
		try {
			await expect.poll(() => snapshot().bashOutput).toContain("running-B");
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
		const file = await store({ name: "共同查看" });
		const second = host.host.createClient();
		const otherEvents = recordEvents(second);
		try {
			await Promise.all([openSession(file), second.dispatch({ action: "openSession", path: file }, null)]);
			await dispatch({ action: "rename", name: "共享标题" });
			expect(readSnapshot(second).name).toBe("共享标题");
			const text = await query({ query: "systemPrompt" });
			expect(text).toBeTruthy();
			expect(JSON.stringify(otherEvents)).not.toContain(JSON.stringify(text));
			await newSession();
			expect(second.selected?.file).toBe(file);
		} finally { second.close(); }
	});

	it("并发打开历史时仅选中最后一次请求的会话", async () => {
		const a = await store({ name: "A" });
		const b = await store({ name: "B" });
		const start = events.length;
		await Promise.all([a, b].map(openSession));
		const selected = events.slice(start).flatMap(event => event.type === "selected" && event.session ? [event.session.path] : []);
		expect(selected).toEqual([b]);
		expect(snapshot().name).toBe("B");
	});

	it("新建尚未完成时打开历史，不再创建空白会话或顶替目标", async () => {
		const file = await store();
		await Promise.all([
			newSession(),
			openSession(file),
		]);
		expect(host.selected?.file).toBe(file);
		expect(host.host.sessions.size).toBe(2);
	});

	it("创建分支只给发起页面回填原文，另一页面继续查看父会话", async () => {
		await send("父会话");
		const initial = snapshot();
		const user = initial.entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
		if (!user) throw new Error("缺少分支起点");
		const second = host.host.createClient(initial.sessionId);
		try {
			await second.dispatch({ action: "openSession", id: initial.sessionId }, null);
			const start = events.length;
			const other = recordEvents(second);
			await dispatch({ action: "fork", entryId: user.id });
			const forked = snapshot().sessionId;
			expect(forked).not.toBe(initial.sessionId);
			const edits = events.slice(start).filter(event => event.type === "editor");
			expect(edits).toEqual([{ type: "editor", sessionId: forked, text: "父会话", mode: "replace" }]);
			expect(other.filter(event => event.type === "editor")).toEqual([]);
			expect(readSnapshot(second).sessionId).toBe(initial.sessionId);
			expect(readSnapshot(second).messages).toEqual(initial.messages);
		} finally { second.close(); }
	});

	it("助手消息不能作为分支起点，失败保留当前会话", async () => {
		const file = await store();
		await openSession(file);
		const initial = snapshot();
		const reply = initial.entries.find((entry) => entry.messages.some((message) => message.role === "assistant"));
		if (!reply) throw new Error("缺少助手消息");
		await expect(dispatch({ action: "fork", entryId: reply.id })).rejects.toThrow("分支起点不是有效消息");
		expect(snapshot()).toMatchObject({ sessionId: initial.sessionId, messages: initial.messages });
	});

	it("后台缓存的会话文件被删除后不能创建替代会话", async () => {
		await send("保存待删除历史");
		const original = host.selected;
		if (!original) throw new Error("缺少初始会话");
		await newSession();
		const current = snapshot().sessionId;
		await rm(original.file);
		await expect(host.dispatch({ action: "openSession", id: original.id }, null)).rejects.toMatchObject({ code: "ENOENT" });
		expect(snapshot().sessionId).toBe(current);
		await expectMissing(original.file);
	});

	it("脚本仍在等待第二个写入时，遥测反映已拒绝的调用，恢复观察后仍可读取", async () => {
		await askBeforeWrite();
		await toggle("codemode", true);
		const code = 'await Promise.allSettled(["one", "two"].map(path => tools.write({ path, content: "x" })))';
		replies.firstTool = { tool: "codemode", args: { code } };
		const telemetry = () => replayEvents(host).find(event => event.type === "telemetry")?.value;
		await host.dispatch({ action: "observe", visible: true, report: "telemetry" }, null);
		const task = send("写入两个文件");
		try {
			await expect.poll(() => readDialogs(host)[0], { timeout: 5000 }).toMatchObject({ kind: "toolApproval", approval: { tool: "write" } });
			await expect.poll(telemetry).toMatchObject({ pending_calls: 3 });
			const [first] = readDialogs(host);
			if (!first) throw new Error("缺少写入审批");
			await dispatch({ action: "dialog", id: first.id, value: "Deny" });
			const expected = { pending_calls: 2, report: { tools: [{ tool: "write", calls: 1 }] } };
			await expect.poll(telemetry).toMatchObject(expected);
			await host.dispatch({ action: "observe", visible: false }, null);
			expect(telemetry()).toBeUndefined();
			await host.dispatch({ action: "observe", visible: true, report: "telemetry" }, null);
			await expect.poll(telemetry).toMatchObject(expected);
		} finally { await dispatch({ action: "abort" }); await task; }
	});

	it("缩短缓存时长后隐藏页面释放会话，恢复观察时仍有原会话和历史", async () => {
		await send("保存历史");
		const before = snapshot();
		await host.dispatch({ action: "observe", visible: false }, null);
		await setIdleLimit(0);
		await expect.poll(() => replayEvents(host).findLast(event => event.type === "snapshot")?.value).toBeNull();
		await host.dispatch({ action: "observe", visible: true }, null);
		expect(snapshot().sessionId).toBe(before.sessionId);
		expect(snapshot().messages).toEqual(before.messages);
	});

	it("缓存只保留最近一个空闲会话，较早的历史可从存储面板清理", async () => {
		await send("先处理的会话");
		const first = host.selected?.file;
		await newSession();
		await send("最近处理的会话");
		const second = host.selected?.file;
		await newSession();
		await setIdleLimit(1);
		await expect.poll(async () => {
			const storage = await host.query({ query: "storage" }, null);
			const sessions = storage.groups.find(group => group.id === "sessions")?.entries;
			return [first, second].map(path => sessions?.find(entry => entry.path === path)?.blocked);
		}).toEqual([null, expect.stringContaining("会话已打开")]);
	});

	it("空闲会话释放后仍保留会话授权，后台等待的审批仍能响应", async () => {
		await askBeforeWrite();
		await setIdleLimit(0);
		const id = snapshot().sessionId;
		const task = send("首次写入");
		try {
			const approval = await singleDialog(host);
			await newSession();
			await send("!echo 后台审批不阻塞新会话");
			await host.dispatch({ action: "openSession", id }, null);
			expect(readDialogs(host)[0]?.id).toBe(approval.id);
			await dispatch({ action: "dialog", id: approval.id, value: "Allow for session" });
			await task;
			await dispatch({ action: "scopeModels", models: ["gui-fixture/second"] });
			await host.dispatch({ action: "observe", visible: false }, null);
			await expect.poll(() => replayEvents(host).findLast(event => event.type === "snapshot")?.value).toBeNull();
			await host.dispatch({ action: "observe", visible: true }, null);
			expect(snapshot().scopedModels).toEqual(["gui-fixture/second"]);
			await rm(path.join(cwd, "output.txt"));
			await send("相同路径再次写入");
			expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		} finally { await host.dispatch({ action: "abort" }, id); await task; }
	});
});
