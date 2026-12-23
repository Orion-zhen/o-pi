import type { SpawnOptionsWithoutStdio } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { takeChildTask } from "../../../../src/harness/tools/subagent/process/channel.ts";
import type { ChildEvent, ChildTask } from "../../../../src/harness/tools/subagent/process/protocol.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindSubagent } from "../../../../src/harness/tools/subagent/register.ts";
import { localAgentWorkspace } from "../../../../src/harness/tools/subagent/workspace.ts";
import type { SubagentProgressCallback, SubagentTask } from "../../../../src/harness/tools/subagent/types.ts";
import { captureTools } from "../../../helpers/tools.ts";
import { useTempDir, useTestConfigs, useTestHome } from "../../../helpers/lifecycle.ts";

const { spawn } = vi.hoisted(() => ({
	spawn: vi.fn<(command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => Child>(),
}));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawn }));
const project = useTempDir("opi-delegate-");
useTestHome();
const configFile = useTestConfigs();
let agentFile: string;
const tasks = new Map<string, ChildTask>();

beforeEach(async () => {
	spawn.mockReset();
	tasks.clear();
	await mkdir(path.join(project.path, ".pi"));
	agentFile = path.join(getAgentDir(), "agents", "review.md");
	await mkdir(path.dirname(agentFile), { recursive: true });
	await writeFile(agentFile, "---\nname: scout:review\ndescription: Review\ntools: read, unregistered\n---\nReview the changes.");
});
afterEach(() => { vi.useRealTimers(); });

function session() {
	const observed: ChildEvent[] = [];
	const appendUsage = vi.fn();
	const state = { tools: ["find", "subagent"], thinking: "low" as import("@earendil-works/pi-agent-core").ThinkingLevel };
	const ctx = { cwd: project.path, get thinkingLevel() { return state.thinking; }, model: { id: "parent", provider: "test" }, sessionManager: { getBranch: () => [] }, isProjectTrusted: () => false };
	const { registered, register } = captureTools();
	const { close } = bindSubagent(register, { onApproval() {},
		pause: new AbortController().signal, resumeRun: () => undefined, deferRun() {},
		appendUsage, loadout: { getAllTools: () => [{ name: "read" }, { name: "find" }, { name: "grep" }, { name: "subagent" }],
		getActiveToolNames: () => state.tools } }, localAgentWorkspace, () => ({ event: event => observed.push(event), close() {} }), async () => ({ kind: "denied" }));
	const tool = registered.find(t => t.name === "subagent");
	if (!tool) throw new Error("Missing subagent tool");
	return { state, ctx, appendUsage, observed,
		shutdown: close,
		run: (request: SubagentTask, signal?: AbortSignal, update?: SubagentProgressCallback) => tool.execute(request.task, request, signal, update, ctx) };
}

class Child extends EventEmitter {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	exitCode: number | null = null;
	send(...events: ChildEvent[]) { for (const e of events) this.stdout.write(`${JSON.stringify(e)}\n`); }
	close(code = 0) { this.exitCode = code; this.emit("close", code); }
	kill = vi.fn((_signal: NodeJS.Signals) => { queueMicrotask(() => this.close(1)); return true; });
}

function onSpawn(action: (child: Child, task: ChildTask) => void) {
	spawn.mockImplementation((_command, _args, options) => {
		const child = new Child();
		void takeChildTask(options.env ?? {}, new AbortController().signal).then(channel => {
			if (!channel) throw new Error("子进程未领取任务");
			const { task } = channel;
			tasks.set(task.task, task);
			action(child, task);
		});
		return child;
	});
}

function usage(input: number, output: number): Usage {
	return { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}
function assistant(content: AssistantMessage["content"], fields: Partial<AssistantMessage>): AssistantMessage {
	return { role: "assistant", api: "openai-completions", provider: "test", model: "child", responseModel: "served-model",
		content, stopReason: "stop", usage: usage(0, 0), timestamp: 1, ...fields };
}
function start(): ChildEvent { return { type: "message_start", message: assistant([], { stopReason: "pending" }) }; }
function end(content: string | AssistantMessage["content"], fields: Partial<AssistantMessage> = {}): ChildEvent {
	return { type: "message_end", message: assistant(typeof content === "string" ? [{ type: "text", text: content }] : content, fields) };
}
type Update = Extract<ChildEvent, { type: "message_update" }>;
function update(assistantMessageEvent: Update["assistantMessageEvent"], tokens = usage(0, 0)): Update {
	return { type: "message_update", assistantMessageEvent, usage: tokens };
}

it("并发工具调用按会话排队，使用提交时的模型和工具", async () => {
	await writeFile(configFile("subagent"), '{"max_concurrency":2}');
	const release = Promise.withResolvers<void>();
	let running = 0, peak = 0;
	onSpawn((child, { task }) => {
		peak = Math.max(peak, ++running);
		void release.promise.then(() => { child.send(start(), end(task)); running--; child.close(); });
	});
	const s = session();
	const first = s.run({ task: "first" }), second = s.run({ profile: "scout:review", task: "second" });
	s.state.thinking = "high"; s.state.tools = ["grep", "subagent"]; s.ctx.model = { id: "second", provider: "test" };
	const third = s.run({ task: "third" });
	s.state.tools = ["subagent"];
	const fourth = s.run({ task: "fourth" });
	try { await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2)); }
	finally { release.resolve(); }
	const results = await Promise.all([first, second, third, fourth]);
	expect(peak).toBe(2);
	expect(results.map(result => result.content[0]?.text)).toEqual(["first", "second", "third", "fourth"]);
	expect(tasks.get("first")).toMatchObject({ trusted: false, tools: ["find"] });
	expect(tasks.get("first")).not.toHaveProperty("profile");
	expect(tasks.get("third")).toMatchObject({ tools: ["grep"], model: "test/second", thinkingLevel: "high" });
	expect(tasks.get("fourth")?.tools).toEqual([]);
});

it("按预设委派时保留任务原文，侧栏收到关联消息的增量，工具返回进度与结果并记录逐轮用量", async () => {
	await writeFile(configFile("subagent"), '{"default_model":"configured","default_thinking_level":"high"}');
	const task = '检查 "auth | tests"\n  再检查 docs';
	const billed = { ...usage(12, 3), cacheRead: 4, totalTokens: 19, cost: { ...usage(0, 0).cost, total: 0.2, totalFromProvider: true } };
	const events: ChildEvent[] = [start(), update({ type: "toolcall_start", id: "r", toolName: "read", contentIndex: 0 }),
		end([{ type: "toolCall", id: "r", name: "read", arguments: { path: "a.ts" } }], { stopReason: "toolUse", usage: usage(6, 2) }),
		{ type: "tool_execution_start", toolName: "read", toolCallId: "r", args: { path: "a.ts" } },
		{ type: "tool_execution_end", toolName: "read", toolCallId: "r", result: { content: [{ type: "text", text: "file" }] }, isError: false },
		start(), end("检查完成", { thinkingLevel: "medium", usage: billed })];
	const s = session();
	onSpawn(child => { child.send(...events); child.close(); });
	const progress = vi.fn<SubagentProgressCallback>();
	await mkdir(path.join(project.path, "src"));
	const result = await s.run({ profile: "scout:review", cwd: "src", task }, undefined, progress);
	const call = spawn.mock.calls[0];
	if (!call) throw new Error("Subagent did not launch");
	const [, args, options] = call;
	expect(options.env?.PI_SUBAGENT_CHILD).toBe("preset");
	const workspaceKey = path.basename(SessionManager.create(project.path).getSessionDir());
	const requested = tasks.get(task);
	if (!requested) throw new Error("Missing child task");
	expect(path.dirname(requested.sessionFile)).toBe(path.join(getAgentDir(), "subagent-runs", workspaceKey));
	expect(requested).toMatchObject({ task, tools: ["read"], model: "configured", thinkingLevel: "high",
		profile: { body: "Review the changes.", projectContext: true } });
	expect(args).not.toContain(task);
	expect(s.observed).toMatchObject(events);
	expect(s.observed[1]).toHaveProperty("message", expect.objectContaining({ role: "assistant" }));
	const snapshots = progress.mock.calls.map(([p]) => p.details);
	expect(snapshots[0]?.status).toBe("pending");
	expect(snapshots).toContainEqual(expect.objectContaining({ status: "running", currentTool: "read", sessionFile: requested.sessionFile }));
	expect(snapshots.every(p => !("output" in p))).toBe(true);
	expect(s.appendUsage.mock.calls).toMatchObject([[{ kind: "subagent", usage: usage(6, 2) }],
		[{ kind: "subagent", note: "scout:review", provider: "test", model: "served-model", usage: billed }]]);
	expect(result).toMatchObject({ content: [{ text: "检查完成" }], details: { status: "completed", task,
		output: "检查完成", model: "test/child", thinkingLevel: "medium", usage: { input: 18, output: 5 } } });
});

it("工具直接返回完整长正文，不创建结果目录", async () => {
	const text = "alpha beta gamma delta ".repeat(5000);
	onSpawn(child => { child.send(start(), end(text)); child.close(); });
	const result = await session().run({ task: "inspect", profile: "scout:review" });
	expect(result.content[0]?.text).toBe(text);
	expect(await readdir(path.join(project.path, ".pi"))).toEqual([]);
});

it("纯文本预设不加载项目上下文，配置的工具不可用时仍能委派", async () => {
	await writeFile(agentFile, "---\nname: writer\ndescription: Writer\ntools: unavailable\nproject-context: false\n---\nSummarize.");
	onSpawn(child => { child.send(start(), end("摘要")); child.close(); });
	const result = await session().run({ profile: "writer", task: "总结" });
	expect(result.content[0]?.text).toBe("摘要");
	expect(tasks.get("总结")).toMatchObject({ tools: [], profile: { body: "Summarize.", projectContext: false } });
});

it("未知预设和越界目录不启动子进程，后续任务仍可使用并发名额", async () => {
	await writeFile(configFile("subagent"), '{"max_concurrency":1}');
	const s = session();
	await expect(s.run({ profile: "missing", task: "inspect" })).rejects.toThrow('Unknown profile "missing"');
	await expect(s.run({ cwd: "..", task: "inspect" })).rejects.toThrow("cwd escapes workspace");
	expect(spawn).not.toHaveBeenCalled();
	onSpawn(child => { child.send(start(), end("done")); child.close(); });
	await expect(s.run({ task: "review" })).resolves.toMatchObject({ content: [{ text: "done" }] });
});

it("最后一轮没有正文时，不把上一轮工具调用前的说明交付给用户", async () => {
	onSpawn(child => {
		child.send(start(), end([{ type: "text", text: "正在检查" }, { type: "toolCall", id: "r", name: "read", arguments: { path: "a.ts" } }],
			{ stopReason: "toolUse" }), start(), end([]));
		child.close();
	});
	const result = await session().run({ task: "inspect" });
	expect(result).toMatchObject({ isError: true, details: { error: "empty output", output: "" } });
});

it("提供方报错时返回原因和子进程诊断", async () => {
	onSpawn(child => { child.stderr.write("provider error: rate limit"); child.send(start(), end("", { stopReason: "error", errorMessage: "rate limit" })); child.close(1); });
	const result = await session().run({ task: "inspect" });
	expect(result).toMatchObject({ isError: true, content: [{ text: "rate limit\nprovider error: rate limit" }] });
});

it("损坏的 JSONL 不作为成功结果，也不重试", async () => {
	onSpawn(child => { child.stdout.write("not-json\n"); child.send(start(), end("done")); child.close(); });
	const result = await session().run({ task: "inspect" });
	expect(result).toMatchObject({ isError: true, details: { error: "Subagent protocol error: 1 malformed event" } });
	expect(spawn).toHaveBeenCalledTimes(1);
});

it("未完成的流式正文不能作为成功结果", async () => {
	onSpawn(child => {
		child.send(start(), update({ type: "text_start", contentIndex: 0 }), update({ type: "text_delta", contentIndex: 0, delta: "未完成" }));
		child.close();
	});
	expect(await session().run({ task: "inspect" })).toMatchObject({ isError: true, details: { error: "Subagent protocol error: incomplete response" } });
});

it("取消正在输出的任务时保留最新正文和 token 数", async () => {
	const controller = new AbortController();
	onSpawn(child => {
		child.send(start(), update({ type: "text_start", contentIndex: 0 }),
			update({ type: "text_delta", contentIndex: 0, delta: "部分" }, usage(10, 1)),
			update({ type: "text_delta", contentIndex: 0, delta: "正文" }, usage(10, 2)));
		controller.abort();
	});
	const result = await session().run({ task: "inspect" }, controller.signal);
	expect(result).toMatchObject({ isError: true, details: { error: "subagent aborted", output: "部分正文", usage: { input: 10, output: 2 } } });
});

it("排队调用可单独取消，关闭会话隔离迟到计费且不影响其他会话", async () => {
	await writeFile(configFile("subagent"), '{"max_concurrency":1}');
	const started = Promise.withResolvers<void>();
	onSpawn((child, { task }) => {
		if (task !== "running") { child.send(start(), end("done")); child.close(); return; }
		child.kill.mockImplementation(() => {
			queueMicrotask(() => { child.send(start(), end("late", { usage: usage(5, 1) })); child.close(1); });
			return true;
		});
		started.resolve();
	});
	const s = session(), other = session();
	const running = s.run({ task: "running" });
	await started.promise;
	const external = new AbortController();
	const canceled = s.run({ task: "cancel" }, external.signal), queued = s.run({ task: "queued" });
	await expect(other.run({ task: "independent" })).resolves.toMatchObject({ content: [{ text: "done" }] });
	external.abort();
	await expect(canceled).rejects.toBe(external.signal.reason);
	const shutdown = expect(queued).rejects.toMatchObject({ name: "AbortError" });
	await s.shutdown();
	await shutdown;
	await expect(running).resolves.toMatchObject({ isError: true, details: { error: "subagent aborted" } });
	expect(s.appendUsage).not.toHaveBeenCalled();
	await expect(other.run({ task: "next" })).resolves.toMatchObject({ content: [{ text: "done" }] });
	expect([...tasks.keys()]).toEqual(["running", "independent", "next"]);
});

it("配置的超时终止阻塞的子进程", async () => {
	await writeFile(configFile("subagent"), '{"timeout_seconds":1}');
	vi.useFakeTimers();
	const started = Promise.withResolvers<Child>();
	onSpawn(child => started.resolve(child));
	const pending = session().run({ task: "inspect" });
	const child = await started.promise;
	await vi.advanceTimersByTimeAsync(1_000);
	await expect(pending).resolves.toMatchObject({ isError: true, details: { error: "subagent timed out" } });
	expect(child.kill).toHaveBeenCalledWith("SIGTERM");
});

it("进度展示失败时先停止子进程，再向工具调用方传播原错误", async () => {
	const failure = new Error("presentation failure");
	const child = new Child();
	child.kill.mockImplementation(() => { setImmediate(() => child.close(1)); return true; });
	spawn.mockImplementation(() => {
		queueMicrotask(() => child.send(start(), update({ type: "toolcall_start", id: "r", toolName: "read", contentIndex: 0 })));
		return child;
	});
	const pending = session().run({ task: "inspect" }, undefined, ({ details }) => {
		if (details.status === "running" && details.currentTool === "read") throw failure;
	});
	await expect(pending.catch(cause => { expect(child.exitCode).toBe(1); throw cause; })).rejects.toBe(failure);
	expect(child.kill).toHaveBeenCalledWith("SIGTERM");
});
