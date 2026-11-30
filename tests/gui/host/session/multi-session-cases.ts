import { readSnapshot } from "../read-snapshot.ts";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionManager, type ExtensionRunner } from "@earendil-works/pi-coding-agent";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { GuiStream } from "../../../../src/gui/host/projection/stream.ts";
import type { GuiClient } from "../../../../src/gui/host/client.ts";
import type { GuiDialog } from "../../../../src/gui/shared/protocol/state.ts";
import * as shellExecution from "../../../../src/harness/shell-tools/execute.ts";
import type { GuiEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { storeSession } from "../../helpers/session-fixture.ts";

const prompt = (text: string) => ({ action: "prompt", text, images: [], files: [], behavior: "followUp" });

async function approvedBash(runner: ExtensionRunner, id: string, input: { command: string }) {
	const tool = runner.getToolDefinition("bash");
	if (!tool) throw new Error("缺少 Bash 工具");
	const stop = new Error("不执行 sudo");
	const execute = vi.spyOn(shellExecution, "runLocalShell").mockRejectedValue(stop);
	try {
		await expect(tool.execute(id, input, undefined, undefined, runner.createToolContext(id, undefined))).rejects.toBe(stop);
		const call = execute.mock.calls[0];
		if (!call) throw new Error("缺少执行计划");
		return { command: call[0].command, askpass: call[2] };
	} finally { execute.mockRestore(); }
}

export function multiSessionTests(context: () => { host: GuiClient; cwd: string; agentDir: string }) {
	describe("多会话执行与客户端隔离", () => {
		afterEach(() => { vi.useRealTimers(); });

		it("回收同工作区的另一会话不会重置 LSP，显式重载才应用新配置", async () => {
			const { host, agentDir } = context();
			const config = path.join(agentDir, "configs", "lsp.jsonc");
			const status = async () => {
				await host.dispatch(prompt("/lsp status"));
				return host.execution.dialogs.notices.at(-1)?.text;
			};
			await writeFile(config, '{"enabled":false}');
			expect(await status()).toContain("LSP disabled");
			const other = host.host.createClient();
			try {
				await other.dispatch({ action: "new" });
				const slot = other.selected;
				if (!slot?.execution || slot === host.selected) throw new Error("缺少第二个活动会话");
				await writeFile(config, '{"enabled":true}');
				await other.dispatch({ action: "deleteSession", path: slot.file });
				expect(slot.execution).toBeUndefined();
				expect(await status()).toContain("LSP disabled");
				await host.dispatch(prompt("/lsp reload"));
				expect(await status()).toContain("LSP enabled");
			} finally { other.close(); }
		});

		it("无人观察时不投影流式消息，恢复观察后结果完整", async () => {
			const { host } = context();
			await host.dispatch({ action: "observe", visible: false });
			const stream = vi.spyOn(GuiStream.prototype, "project");
			try {
				await host.dispatch(prompt("后台检查文件并写入结果"));
				expect(stream).not.toHaveBeenCalled();
				await host.dispatch({ action: "observe", visible: true });
				expect(JSON.stringify(readSnapshot(host).messages)).toContain("GUI completed");
			} finally { stream.mockRestore(); }
		});

		it("重连时缓存失效也先重放目标导航，不回退到空工作区", async () => {
			const { host } = context();
			await host.dispatch(prompt("保存 A"));
			const a = host.selected;
			if (!a) throw new Error("缺少初始会话");
			await host.dispatch({ action: "new" });
			SessionManager.open(a.file).appendSessionInfo("来自 TUI 的标题");
			const reconnect = host.host.createClient(a.id);
			try {
				const events: GuiEvent[] = [];
				reconnect.replay((event) => events.push(event));
				expect(events.find((event) => event.type === "selected")).toEqual({ type: "selected", session: { id: a.id, cwd: a.cwd, path: a.file } });
				await reconnect.dispatch({ action: "openSession", id: a.id });
				expect(readSnapshot(reconnect).name).toBe("来自 TUI 的标题");
			} finally { reconnect.close(); }
		});

		it("回收后控制、草稿和文件读取不加载 SDK，恢复时保留身份与草稿", async () => {
			const { host, cwd } = context();
			const logical = host.selected;
			if (!logical) throw new Error("缺少逻辑会话");
			const file = logical.file;
			await mkdir(path.join(cwd, "inputs"));
			await host.dispatch({ action: "observe", visible: false });
			await host.dispatch({ action: "saveGuiConfig", original: "", content: '{"sessionCache":{"idleLimit":0}}' });
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(Date.now() + 60_000);
			const collecting = host.host.collect();
			await host.dispatch({ action: "abort" }, logical.id);
			await collecting;
			for (const action of [{ action: "abort" }, { action: "cancelLogin" }, { action: "clearNotices", ids: [] }] as const) {
				await host.dispatch(action, logical.id);
				expect(logical.execution).toBeUndefined();
			}
			await expect(host.dispatch({ action: "dialog", id: "expired", value: null }, logical.id)).rejects.toThrow("对话框已结束");
			await host.dispatch({ action: "draft", text: "回收后的草稿" }, logical.id);
			await expect(host.query({ query: "files", prefix: "in" }, logical.id)).resolves.toEqual(["input.txt", "inputs/"]);
			logical.reserveDeletion();
			try {
				await expect(host.dispatch({ action: "draft", text: "不能写入" }, logical.id)).rejects.toThrow("正在删除");
				await expect(host.query({ query: "files", prefix: "in" }, logical.id)).rejects.toThrow("正在删除");
			} finally { logical.cancelDeletion(); }
			const replay: GuiEvent[] = [];
			host.replay((event) => replay.push(event));
			expect(replay).toContainEqual({ type: "selected", session: { id: logical.id, cwd, path: file } });
			expect(replay).toContainEqual({ type: "snapshot", value: null });
			expect(await host.query({ query: "workspaceFiles", cwd, path: "" }, null)).toContainEqual({ name: "input.txt", path: "input.txt", kind: "file" });
			expect(logical.execution).toBeUndefined();
			await host.dispatch({ action: "openSession", path: file });
			expect(host.selected).toBe(logical);
			expect(readSnapshot(host).sessionId).toBe(logical.id);
			expect(host.readDraft(logical.id)).toBe("回收后的草稿");
		});

		it("A 等待审批时 B 可完成 Shell，切回只显示 A 的审批并消费一次", async () => {
			const { host: first, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const original = readSnapshot(first).sessionId;
			const task = first.dispatch(prompt("任务 A"));
			await expect.poll(() => first.execution.dialogs.list().length).toBe(1);
			const approval = first.execution.dialogs.list()[0];
			if (!approval) throw new Error("缺少审批");
			const second = first.host.createClient();
			const events: GuiEvent[] = [];
			second.subscribe((event) => events.push(event));
			try {
				await second.dispatch({ action: "new" });
				expect(readSnapshot(first).sessionId).toBe(original);
				expect(second.execution.dialogs.list()).toEqual([]);
				await second.dispatch(prompt("!printf independent-B"));
				expect(JSON.stringify(readSnapshot(second).messages)).toContain("independent-B");
				expect(JSON.stringify(readSnapshot(first).messages)).not.toContain("independent-B");
				expect(first.execution.dialogs.list()[0]?.id).toBe(approval.id);
				await second.dispatch({ action: "openSession", id: original });
				expect(second.runtime).toBe(first.runtime);
				expect(second.execution.dialogs.list()[0]?.id).toBe(approval.id);
				await second.dispatch({ action: "dialog", id: approval.id, value: "Allow once" });
				await task;
				await expect(first.dispatch({ action: "dialog", id: approval.id, value: "Allow once" })).rejects.toThrow();
				await expect.poll(() => events.filter((event) => event.type === "activity").at(-1)?.value.find((item) => item.sessionId === original))
					.toMatchObject({ state: "idle", completedAt: expect.any(Number) });
			} finally { await first.dispatch({ action: "abort" }, original); await task; second.close(); }
		});

		it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("sudo 密码只交给审批连接，关闭连接会取消重试", async () => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "shell-tools.jsonc"), '{"environment":{"inherit":false}}');
			const other = host.host.createClient(host.selected?.id);
			host.connect(() => {});
			const connection = other.connect(() => {});
			const visibleDialogs = (client: GuiClient): GuiDialog[] => {
				const result: GuiDialog[] = [];
				client.replay((event) => { if (event.type === "dialogs") result.push(...event.value); });
				return result;
			};
			try {
				const runner = host.runtime.session.extensionRunner;
				const input = { command: "sudo id" };
				const approving = runner.emitToolCall({ type: "tool_call", toolCallId: "sudo-call", toolName: "bash", input });
				await expect.poll(() => visibleDialogs(other).length).toBe(1);
				const [approval] = visibleDialogs(other);
				if (approval?.kind !== "shellApproval") throw new Error("缺少审批");
				expect(approval.options.map(({ value }) => value)).toEqual(["Allow once", "Deny", "Deny with instruction"]);
				await other.dispatch({ action: "dialog", id: approval.id, value: "Allow once" });
				await expect(approving).resolves.toBeUndefined();
				const plan = await approvedBash(runner, "sudo-call", input);
				if (!plan.askpass) throw new Error("缺少 sudo 密码回调");
				expect(plan.command).toBe("exec /usr/bin/sudo -A -- id");
				const askpass = plan.askpass;
				const signal = new AbortController().signal;
				expect(visibleDialogs(other)).toMatchObject([{ id: approval.id, stage: { kind: "waiting" } }]);
				await other.dispatch({ action: "dialog", id: approval.id, value: null });
				expect(visibleDialogs(other)).toEqual([]);
				const password = askpass(false, signal);
				const [challenge] = visibleDialogs(other);
				if (challenge?.kind !== "shellApproval" || challenge.stage.kind !== "prompting") throw new Error("缺少密码框");
				expect(challenge.id).toBe(approval.id);
				expect(visibleDialogs(host)).toEqual([]);
				await expect(host.dispatch({ action: "dialog", id: approval.id, token: challenge.stage.token, value: "wrong client" })).rejects.toThrow();
				await other.dispatch({ action: "dialog", id: approval.id, token: challenge.stage.token, value: "test-only" });
				await expect(password).resolves.toBe("test-only");
				expect(visibleDialogs(other)[0]).toMatchObject({ id: approval.id, stage: { kind: "submitted" } });
				const retry = askpass(true, signal);
				const [retried] = visibleDialogs(other);
				expect(retried).toMatchObject({ id: approval.id, stage: { kind: "prompting", retry: true } });
				expect(retried).not.toHaveProperty("stage.token", challenge.stage.token);
				connection.close();
				await expect(retry).resolves.toBeUndefined();
				other.connect(() => {});
				expect(visibleDialogs(other)).toEqual([]);
			} finally { other.close(); }
		});

		it("策略直接放行的 sudo 保留原命令，不绑定密码输入", async () => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"ui":{"timeout_seconds":1},"tools":{"shell":{"facts":{"sudo":false}}}}');
			await writeFile(path.join(agentDir, "configs", "shell-tools.jsonc"), '{"environment":{"inherit":false}}');
			const runner = host.runtime.session.extensionRunner;
			const input = { command: "sudo id" };
			await expect(runner.emitToolCall({ type: "tool_call", toolName: "bash", toolCallId: "auto", input })).resolves.toBeUndefined();
			const plan = await approvedBash(runner, "auto", input);
			expect(plan).toEqual({ command: input.command, askpass: undefined });
		});

		it("停止 B 不取消后台 A，停止后旧审批不能恢复任务", async () => {
			const { host, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			const a = readSnapshot(host).sessionId;
			const first = host.dispatch(prompt("等待批准的 A"));
			await expect.poll(() => host.execution.dialogs.list().length).toBe(1);
			const approval = host.execution.dialogs.list()[0];
			if (!approval) throw new Error("缺少审批");
			await host.dispatch({ action: "new" });
			const b = readSnapshot(host).sessionId;
			const second = host.dispatch(prompt("!printf running-B; sleep 30"));
			try {
				await expect.poll(() => readSnapshot(host).bashOutput).toContain("running-B");
				await host.dispatch({ action: "abort" }, b);
				await second;
				await host.dispatch({ action: "openSession", id: a });
				expect(host.execution.dialogs.list()[0]?.id).toBe(approval.id);
				await host.dispatch({ action: "abort" }, a);
				await first;
				await expect(host.dispatch({ action: "dialog", id: approval.id, value: "Allow once" }, a)).rejects.toThrow();
			} finally { await host.dispatch({ action: "abort" }, a); await host.dispatch({ action: "abort" }, b); await Promise.all([first, second]); }
		});

		it("并发打开同一历史只创建一个运行实例，界面命令不广播到其他页面", async () => {
			const { host, cwd, agentDir } = context();
			const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "共同查看" });
			const second = host.host.createClient();
			const events: GuiEvent[] = [];
			second.subscribe((event) => events.push(event));
			try {
				await Promise.all([host.dispatch({ action: "openSession", path: file }), second.dispatch({ action: "openSession", path: file })]);
				expect(host.runtime).toBe(second.runtime);
				await host.dispatch({ action: "view", view: "system" });
				expect(events.some((event) => event.type === "panel")).toBe(false);
				await host.dispatch({ action: "new" });
				expect(second.selected?.file).toBe(file);
			} finally { second.close(); }
		});

		it("创建分支不替换另一页面仍在查看的父会话", async () => {
			const { host } = context();
			await host.dispatch(prompt("父会话"));
			const snapshot = readSnapshot(host);
			const user = snapshot.entries.find((entry) => entry.type === "message" && entry.messages[0]?.role === "user");
			if (!user) throw new Error("缺少分支起点");
			const second = host.host.createClient(snapshot.sessionId);
			try {
				await second.dispatch({ action: "openSession", id: snapshot.sessionId });
				await host.dispatch({ action: "fork", entryId: user.id });
				expect(readSnapshot(host).sessionId).not.toBe(snapshot.sessionId);
				expect(readSnapshot(second).sessionId).toBe(snapshot.sessionId);
				expect(readSnapshot(second).messages).toEqual(snapshot.messages);
			} finally { second.close(); }
		});

		it("后台缓存的会话文件被删除后不能创建替代会话", async () => {
			const { host } = context();
			await host.dispatch(prompt("保存待删除历史"));
			const original = host.selected;
			if (!original) throw new Error("缺少初始会话");
			await host.dispatch({ action: "new" });
			const current = readSnapshot(host).sessionId;
			await rm(original.file);
			await expect(host.dispatch({ action: "openSession", id: original.id })).rejects.toMatchObject({ code: "ENOENT" });
			expect(readSnapshot(host).sessionId).toBe(current);
			await expect(readFile(original.file)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("未超时实例全部保留，超时实例按 LRU 最多保留三个且不受未超时实例挤占", async () => {
			const { host } = context();
			vi.useFakeTimers({ toFake: ["Date"] });
			const cached: { id: string; instance: GuiClient["execution"] }[] = [];
			for (let index = 0; index < 5; index++) {
				await host.dispatch(prompt(`!printf cached-${index}`));
				cached.push({ id: readSnapshot(host).sessionId, instance: host.execution });
				await host.dispatch({ action: "new" });
				vi.setSystemTime(Date.now() + 1_000);
			}
			await host.host.collect();
			for (const item of cached) expect(host.host.sessions.get(item.id)?.execution).toBe(item.instance);
			vi.setSystemTime(Date.now() + 60_000);
			const recent = { id: readSnapshot(host).sessionId, instance: host.execution };
			await host.dispatch(prompt("!printf recent"));
			await host.dispatch({ action: "new" });
			const current = host.runtime;
			await host.host.collect();
			for (const [index, item] of cached.entries())
				expect(host.host.sessions.get(item.id)?.execution).toBe(index < 2 ? undefined : item.instance);
			expect(host.host.sessions.get(recent.id)?.execution).toBe(recent.instance);
			expect(host.runtime).toBe(current);
		});

		it("超时实例未超过保留额度时，多次扫描仍不释放", async () => {
			const { host } = context();
			vi.useFakeTimers({ toFake: ["Date"] });
			const a = { id: readSnapshot(host).sessionId, instance: host.execution };
			await host.dispatch(prompt("!printf cached-a"));
			await host.dispatch({ action: "new" });
			const b = { id: readSnapshot(host).sessionId, instance: host.execution };
			await host.dispatch(prompt("!printf cached-b"));
			await host.dispatch({ action: "new" });
			for (const elapsed of [60_000, 600_000]) {
				vi.setSystemTime(Date.now() + elapsed);
				await host.host.collect();
				expect(host.host.sessions.get(a.id)?.execution).toBe(a.instance);
				expect(host.host.sessions.get(b.id)?.execution).toBe(b.instance);
			}
		});

		it("保留额度为零仍须等待超时，隐藏页面回收后恢复同一空白会话", async () => {
			const { cwd, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "gui.jsonc"), '{"sessionCache":{"idleLimit":0}}');
			const service = new GuiHost();
			const client = service.createClient();
			try {
				await service.start(cwd);
				vi.useFakeTimers({ toFake: ["Date"] });
				const id = readSnapshot(client).sessionId;
				const original = client.runtime;
				const events: GuiEvent[] = [];
				client.subscribe((event) => events.push(event));
				await client.dispatch({ action: "observe", visible: false });
				events.length = 0;
				vi.setSystemTime(Date.now() + 59_999);
				await service.collect();
				expect(client.runtime).toBe(original);
				vi.setSystemTime(Date.now() + 1);
				await service.collect();
				expect(events.some((event) => event.type === "snapshot")).toBe(false);
				await client.dispatch({ action: "observe", visible: true });
				expect(readSnapshot(client).sessionId).toBe(id);
				expect(client.runtime).not.toBe(original);
				expect(readSnapshot(client).messages).toEqual([]);
			} finally { await service.dispose(); }
		});

		it("保存缓存数量后按最近使用回收，删除覆盖后恢复默认策略", async () => {
			const { host } = context();
			vi.useFakeTimers({ toFake: ["Date"] });
			const a = { id: readSnapshot(host).sessionId, runtime: host.runtime };
			await host.dispatch(prompt("!printf cached-a"));
			await host.dispatch({ action: "new" });
			vi.setSystemTime(Date.now() + 1_000);
			const b = { id: readSnapshot(host).sessionId, runtime: host.runtime };
			await host.dispatch(prompt("!printf cached-b"));
			await host.dispatch({ action: "new" });
			const current = host.runtime;
			const content = '{"sessionCache":{"idleLimit":1}}';
			await host.dispatch({ action: "saveGuiConfig", original: "", content });
			vi.setSystemTime(Date.now() + 60_000);
			await host.host.collect();
			expect(host.runtime).toBe(current);
			await host.dispatch({ action: "openSession", id: b.id });
			expect(host.runtime).toBe(b.runtime);
			await host.dispatch({ action: "openSession", id: a.id });
			expect(host.runtime).not.toBe(a.runtime);
			const restored = host.runtime;
			await host.dispatch({ action: "saveGuiConfig", original: content, content: "{}" });
			await host.dispatch({ action: "new" });
			vi.setSystemTime(Date.now() + 60_000);
			await host.host.collect();
			await host.dispatch({ action: "openSession", id: a.id });
			expect(host.runtime).toBe(restored);
		});

		it("缩短过期时长会重设已有扫描计时器，隐藏的空闲实例自动回收", async () => {
			const { host } = context();
			const slot = host.selected;
			if (!slot) throw new Error("缺少会话");
			const original = host.runtime;
			await host.dispatch({ action: "observe", visible: false });
			await host.dispatch({ action: "saveGuiConfig", original: "", content: '{"sessionCache":{"idleLimit":0,"idleMs":25}}' });
			await expect.poll(() => slot.execution, { timeout: 3_000 }).toBeUndefined();
			await host.dispatch({ action: "observe", visible: true });
			expect(readSnapshot(host).sessionId).toBe(slot.id);
			expect(host.runtime).not.toBe(original);
		});

		it("非法配置不阻止启动，在覆盖路径内修复后立即启用回收", async () => {
			const { cwd, agentDir } = context();
			process.env.PI_GUI_CONFIG = path.join(agentDir, "custom-gui.jsonc");
			const invalid = '{"sessionCache":{"idleMs":0}}';
			await writeFile(process.env.PI_GUI_CONFIG, invalid);
			const service = new GuiHost();
			const client = service.createClient();
			try {
				await service.start(cwd);
				vi.useFakeTimers({ toFake: ["Date"] });
				const original = client.runtime;
				const id = readSnapshot(client).sessionId;
				expect(await client.query({ query: "guiConfig" })).toMatchObject({ path: process.env.PI_GUI_CONFIG, state: "error" });
				await client.dispatch({ action: "observe", visible: false });
				vi.setSystemTime(Date.now() + 60_000);
				await service.collect();
				await client.dispatch({ action: "observe", visible: true });
				expect(client.runtime).toBe(original);
				await client.dispatch({ action: "saveGuiConfig", original: invalid, content: '{"sessionCache":{"idleLimit":0}}' });
				await client.dispatch({ action: "observe", visible: false });
				vi.setSystemTime(Date.now() + 60_000);
				await service.collect();
				await client.dispatch({ action: "observe", visible: true });
				expect(readSnapshot(client).sessionId).toBe(id);
				expect(client.runtime).not.toBe(original);
			} finally { await service.dispose(); }
		});

		it("回收空闲实例后恢复历史和会话授权，等待审批的实例不回收", async () => {
			const { cwd, agentDir } = context();
			await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
			await writeFile(path.join(agentDir, "configs", "gui.jsonc"), '{"sessionCache":{"idleLimit":0}}');
			const service = new GuiHost();
			const client = service.createClient();
			try {
				await service.start(cwd);
				vi.useFakeTimers({ toFake: ["Date"] });
				const a = readSnapshot(client).sessionId;
				const original = client.runtime;
				const task = client.dispatch(prompt("首次写入"));
				await expect.poll(() => client.execution.dialogs.list().length).toBe(1);
				const approval = client.execution.dialogs.list()[0];
				if (!approval) throw new Error("缺少审批");
				await client.dispatch({ action: "new" });
				vi.setSystemTime(Date.now() + 60_000);
				await service.collect();
				await client.dispatch({ action: "openSession", id: a });
				expect(client.runtime).toBe(original);
				await client.dispatch({ action: "dialog", id: approval.id, value: "Allow for session" });
				await task;
				await client.dispatch({ action: "scopeModels", models: ["gui-fixture/second", "gui-fixture/test"] });
				const before = readSnapshot(client).messages;
				await client.dispatch({ action: "new" });
				vi.setSystemTime(Date.now() + 60_000);
				await service.collect();
				await client.dispatch({ action: "openSession", id: a });
				expect(client.runtime).not.toBe(original);
				expect(readSnapshot(client).messages).toEqual(before);
				expect(readSnapshot(client).scopedModels).toEqual(["gui-fixture/second", "gui-fixture/test"]);
				await client.dispatch(prompt("相同路径再次写入"));
				expect(client.execution.dialogs.list()).toEqual([]);
				expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
				await client.dispatch({ action: "new" });
				vi.setSystemTime(Date.now() + 60_000);
				await service.collect();
				const modelsFile = path.join(agentDir, "models.json");
				const modelConfig = JSON.parse(await readFile(modelsFile, "utf8")) as { providers: Record<string, { models: { id: string }[] }> };
				const provider = modelConfig.providers["gui-fixture"];
				if (!provider) throw new Error("缺少测试提供方");
				provider.models = provider.models.filter((model) => model.id !== "second");
				await writeFile(modelsFile, JSON.stringify(modelConfig));
				await client.dispatch({ action: "openSession", id: a });
				expect(readSnapshot(client).scopedModels).toEqual(["gui-fixture/test", "gui-fixture/second"]);
				expect(readSnapshot(client).messages.length).toBeGreaterThan(before.length);
				await client.dispatch({ action: "new" });
				const separate = client.dispatch(prompt("新会话不继承授权"));
				await expect.poll(() => client.execution.dialogs.list().length).toBe(1);
				await client.dispatch({ action: "abort" });
				await separate;
			} finally { await service.dispose(); }
		});
	});
}
