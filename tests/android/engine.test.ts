import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import type { EngineMessage } from "../../src/gui/shared/protocol/connection.ts";
import { GuiReceiver, type GuiFrame, type GuiFrameEvent } from "../../src/gui/shared/protocol/sync.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { useTempDir } from "../helpers/lifecycle.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { startModelServer } from "../helpers/model-server.ts";
import { expectMissing, requireWriteApproval } from "../host/fixtures.ts";
import { fileTurns, startAndroidModel, type Turn } from "./model.ts";

const temp = useTempDir("opi-android-engine-");

async function openEngine(cwd: string, agent: string) {
	await promisify(execFile)("bun", ["run", "build:android-engine", temp.path]);
	const script = join(temp.path, "host.mjs");
	await writeFile(script, `import { subscribe } from "node:diagnostics_channel";
let listening = false;
subscribe("tracing:net.server.listen:asyncEnd", () => { listening = true; });
const { startEngine } = await import("./app/engine.mjs");
const engine = startEngine(process.cwd(), json => process.send(JSON.parse(json)));
process.on("message", async message => {
	if (message === "dispose") {
		await engine.dispose();
		if (listening) throw new Error("嵌入式引擎不应监听网络端口");
		process.disconnect();
	} else for (const command of [message].flat()) engine.receive(JSON.stringify(command));
});`);
	// 临时目录内的写入免审批，不能把整个工作区放在 TMPDIR 下。
	const tmp = join(temp.path, "tmp");
	await mkdir(tmp);
	const child = fork(script, [], {
		cwd, execArgv: [], windowsHide: true, timeout: 10_000,
		env: { PATH: temp.path, HOME: temp.path, USERPROFILE: temp.path, TMPDIR: tmp, TMP: tmp, TEMP: tmp, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1" },
	});
	const exited = once(child, "exit");
	let receiver = new GuiReceiver();
	const starts: GuiFrame[] = [];
	const events: GuiFrameEvent[] = [];
	const replies = new Map<number, EngineMessage>();
	child.on("message", (message: EngineMessage) => {
		if (message.kind === "delivery") {
			if (message.value.kind !== "frame") return;
			if (message.value.events.some(event => event.type === "client")) {
				starts.push(message.value);
				receiver = new GuiReceiver();
			}
			for (const event of message.value.events) events.push(receiver.accept(event));
			child.send({ kind: "ack", id: message.value.id });
		} else replies.set(message.id, message);
	});
	child.send({ kind: "subscribe" });
	const snapshot = () => events.findLast(event => event.type === "snapshot")?.value;
	return {
		child, starts, events, replies, snapshot,
		dialog: () => events.findLast(event => event.type === "dialogs")?.value[0],
		prompt: (id: number, text: string) => child.send({ kind: "action", id, value: { sessionId: snapshot()?.sessionId,
			value: { action: "prompt", text, images: [], files: [], behavior: "steer" } } }),
		async [Symbol.asyncDispose]() {
			if (child.connected) child.send("dispose");
			expect(await exited).toEqual([0, null]);
		},
	};
}

it("仓库外的 Node 能在启动期间回应信任请求、浏览文件并重新订阅会话", async () => {
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	await writeConfigs(agent, { resources: { default_project_trust: "ask" } });
	await mkdir(join(cwd, ".pi"), { recursive: true });
	await writeFile(join(cwd, ".pi", "SYSTEM.md"), "TRUSTED_ONLY");
	await writeFile(join(cwd, "示例.txt"), "来自手机的正文\n");
	await writeFile(join(cwd, "示例.svg"), "<svg></svg>");
	await using engine = await openEngine(cwd, agent);
	const { child, starts, events, replies, snapshot, dialog } = engine;
	const files = await readdir(join(temp.path, "app"), { recursive: true });
	expect(files.filter(file => file.endsWith(".node") || file === "node_modules")).toEqual([]);
	await expect.poll(dialog).toMatchObject({ title: `信任项目：${cwd}` });
	const sessionId = events.findLast(event => event.type === "selected")?.session?.id;
	expect(sessionId).toBeTruthy();
	child.send({ kind: "action", id: 1, value: { sessionId, value: { action: "dialog", id: dialog()?.id, value: "不信任项目" } } });
	await expect.poll(() => replies.get(1)).toMatchObject({ kind: "result" });
	await expect.poll(snapshot).toMatchObject({ sessionId, cwd });
	const query = (id: number, value: unknown) => child.send({ kind: "query", id, value: { sessionId: null, value } });
	query(2, { query: "workspaceFiles", cwd, path: "" });
	query(3, { query: "previewFile", cwd });
	await expect.poll(() => replies.get(3)).toMatchObject({ kind: "error", message: expect.any(String) });
	await expect.poll(() => replies.get(2)).toMatchObject({ kind: "result", value: expect.arrayContaining([expect.objectContaining({ name: "示例.txt" })]) });
	query(4, { query: "previewFile", cwd, path: "示例.txt" });
	await expect.poll(() => replies.get(4)).toMatchObject({ kind: "result", value: { content: { kind: "text", text: "来自手机的正文\n" } } });
	// 逐次等待导航确认，避免多个事件合在同一帧而没有跨过发送窗口。
	for (let id = 5; id < 10; id++) {
		child.send({ kind: "action", id, value: { sessionId, value: { action: "workspace", path: cwd, navigationId: id } } });
		await expect.poll(() => events.some(event => event.type === "navigationComplete" && event.id === id)).toBe(true);
	}
	query(10, { query: "previewFile", cwd, path: "示例.svg" });
	await expect.poll(() => replies.get(10)).toMatchObject({ kind: "result", value: { content: { kind: "unavailable", reason: expect.stringContaining("图片") } } });
	const client = events.find(event => event.type === "client");
	expect(client).toBeDefined();
	// 同一批命令跨过订阅边界，让旧查询的结果、错误和导航确认在新页面订阅后返回。
	events.length = 0;
	child.send([
		{ kind: "query", id: 11, value: { sessionId: null, value: { query: "bashAvailable", config: "bash" } } },
		{ kind: "query", id: 12, value: { sessionId: null, value: { query: "lastReply" } } },
		{ kind: "action", id: 13, value: { sessionId, value: { action: "openSession", id: sessionId, navigationId: 13 } } },
		{ kind: "unsubscribe" }, { kind: "subscribe" },
	]);
	await expect.poll(snapshot).toMatchObject({ sessionId, cwd });
	query(14, { query: "previewFile", cwd, path: "示例.txt" });
	await expect.poll(() => replies.get(14)).toMatchObject({ kind: "result" });
	expect(replies.has(11)).toBe(false);
	expect(replies.has(12)).toBe(false);
	expect(starts.map(frame => frame.id)).toEqual([1, 1]);
	expect(starts[1]?.events).toContainEqual(client);
	expect(starts[1]?.events).toContainEqual({ type: "snapshot", value: expect.objectContaining({ sessionId, cwd }) });
	child.send({ kind: "action", id: 15, value: { sessionId, value: { action: "workspace", path: cwd, navigationId: 15 } } });
	await expect.poll(() => replies.get(15)).toMatchObject({ kind: "result" });
	expect(replies.has(13)).toBe(false);
	expect(events.filter(event => event.type === "navigationComplete")).toEqual([{ type: "navigationComplete", id: 15 }]);
});

it("打包引擎通过流式补丁输出中文，中断后可以继续对话", async () => {
	const chunks = ["开头", "中间", "结尾"];
	const model = await startModelServer(() => ({ text: "", chunks, intervalMs: 250 }));
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	await mkdir(cwd);
	await configureModel(agent, model.url, "local");
	await using engine = await openEngine(cwd, agent);
	const { child, replies, snapshot, events, prompt } = engine;
	await expect.poll(snapshot).toMatchObject({ model: { id: "test" }, canSubmit: true });
	const sessionId = snapshot()?.sessionId;
	const assistants = () => snapshot()?.entries.flatMap(entry => entry.messages).filter(m => m.role === "assistant");
	prompt(1, "先中断");
	await expect.poll(() => snapshot()?.streamingMessage).toMatchObject({ content: [{ text: "开头" }] });
	child.send({ kind: "action", id: 2, value: { sessionId, value: { action: "abort" } } });
	await expect.poll(() => replies.get(2)).toMatchObject({ kind: "result" });
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }]);
	await expect.poll(() => snapshot()?.running).toBe(false);
	const start = events.length;
	prompt(3, "完整输出");
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }, { stopReason: "stop", content: [{ text: chunks.join("") }] }]);
	const partials = events.slice(start).flatMap(event => {
		const message = event.type === "snapshot" && event.value?.streamingMessage;
		return message && message.role === "assistant" ? message.content.flatMap(block => block.type === "text" ? [block.text] : []) : [];
	});
	expect(partials).toEqual(expect.arrayContaining(["开头", "开头中间"]));
	expect(model.requests).toHaveLength(2);
});

it("嵌入式引擎无法启动子代理时仍可读取文件、拒绝写入和单次批准", async () => {
	const sample = randomUUID();
	const turns: Turn[] = [
		["user", "尝试委派", { tool: "subagent", args: { task: "列出工作区文件" } }],
		["tool", "嵌入式运行时不能启动独立的 opi 子进程", { text: "无法委派。" }],
		...fileTurns(sample),
	];
	const model = await startAndroidModel(turns);
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	const output = join(cwd, "结果.txt");
	await mkdir(cwd);
	await writeFile(join(cwd, "输入.txt"), `私有输入：${sample}`);
	await configureModel(agent, model.url, "local", { settings: { default_tools: ["subagent", "read", "write"] } });
	await requireWriteApproval(agent);
	await using engine = await openEngine(cwd, agent);
	const { child, replies, snapshot, dialog, prompt } = engine;
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	const sessionId = snapshot()?.sessionId;
	prompt(1, "尝试委派");
	await expect.poll(() => replies.get(1)).toMatchObject({ kind: "result" });
	for (const [id, text, value] of [[2, "读取输入并写入结果", "Deny"], [4, "再次请求写入", "Allow once"]] as const) {
		prompt(id, text);
		await expect.poll(dialog).toMatchObject({ kind: "toolApproval", approval: { tool: "write", detail: { path: output, content: `核对完成\n${sample}` } } });
		await expectMissing(output);
		child.send({ kind: "action", id: id + 1, value: { sessionId, value: { action: "dialog", id: dialog()?.id, value } } });
		await expect.poll(() => replies.get(id + 1)).toMatchObject({ kind: "result" });
		await expect.poll(() => replies.get(id)).toMatchObject({ kind: "result" });
		await expect.poll(dialog).toBeUndefined();
		if (value === "Deny") await expectMissing(output);
	}
	expect(model.requests).toHaveLength(turns.length);
	await expect.poll(() => snapshot()?.entries.at(-1)?.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ text: "已写入结果。" }] });
	expect(await readFile(output, "utf8")).toBe(`核对完成\n${sample}`);
	child.send({ kind: "query", id: 6, value: { sessionId: null, value: { query: "previewFile", cwd, path: "结果.txt" } } });
	await expect.poll(() => replies.get(6)).toMatchObject({ kind: "result", value: { content: { kind: "text", text: `核对完成\n${sample}` } } });
});
