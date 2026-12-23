import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import type { EngineMessage } from "../../src/gui/shared/protocol/connection.ts";
import { GuiReceiver, type GuiFrameEvent } from "../../src/gui/shared/protocol/sync.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { useTempDir } from "../helpers/lifecycle.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { startModelServer } from "../helpers/model-server.ts";

const temp = useTempDir("opi-android-engine-");

async function openEngine(cwd: string, agent: string) {
	await promisify(execFile)("bun", ["run", "build:android-engine", temp.path]);
	const script = join(temp.path, "host.mjs");
	await writeFile(script, `import { startEngine } from "./app/engine.mjs";
const engine = startEngine(process.cwd(), json => process.send(JSON.parse(json)));
process.on("message", async message => {
	if (message === "dispose") {
		await engine.dispose();
		process.disconnect();
	} else engine.receive(JSON.stringify(message));
});`);
	const child = fork(script, [], {
		cwd, execArgv: [], windowsHide: true, timeout: 10_000,
		env: { PATH: temp.path, HOME: temp.path, USERPROFILE: temp.path, TMPDIR: temp.path, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1" },
	});
	const exited = once(child, "exit");
	const receiver = new GuiReceiver();
	const events: GuiFrameEvent[] = [];
	const replies = new Map<number, EngineMessage>();
	child.on("message", (message: EngineMessage) => {
		if (message.kind === "delivery") {
			if (message.value.kind !== "frame") return;
			for (const event of message.value.events) events.push(receiver.accept(event));
			child.send({ kind: "ack", id: message.value.id });
		} else replies.set(message.id, message);
	});
	child.send({ kind: "subscribe" });
	return {
		child, events, replies,
		snapshot: () => events.findLast(event => event.type === "snapshot")?.value,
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
	const { child, events, replies, snapshot } = engine;
	const files = await readdir(join(temp.path, "app"), { recursive: true });
	expect(files.filter(file => file.endsWith(".node") || file === "node_modules")).toEqual([]);
	const dialog = () => events.findLast(event => event.type === "dialogs")?.value[0];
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
	child.send({ kind: "unsubscribe" });
	events.length = 0;
	child.send({ kind: "subscribe" });
	await expect.poll(snapshot).toMatchObject({ sessionId, cwd });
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
	const { child, replies, snapshot, events } = engine;
	await expect.poll(snapshot).toMatchObject({ model: { id: "test" }, canSubmit: true });
	const sessionId = snapshot()?.sessionId;
	const prompt = (id: number, text: string) => child.send({ kind: "action", id, value: { sessionId,
		value: { action: "prompt", text, images: [], files: [], behavior: "steer" } } });
	const assistants = () => snapshot()?.entries.flatMap(entry => entry.messages).filter(m => m.role === "assistant");
	prompt(1, "先中断");
	await expect.poll(() => snapshot()?.streamingMessage).toMatchObject({ content: [{ text: "开头" }] });
	child.send({ kind: "action", id: 2, value: { sessionId, value: { action: "abort" } } });
	await expect.poll(() => replies.get(2)).toMatchObject({ kind: "result" });
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }]);
	await expect.poll(() => snapshot()?.running).toBe(false);
	events.length = 0;
	prompt(3, "完整输出");
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }, { stopReason: "stop", content: [{ text: chunks.join("") }] }]);
	const partials = events.flatMap(event => {
		const message = event.type === "snapshot" && event.value?.streamingMessage;
		return message && message.role === "assistant" ? message.content.flatMap(block => block.type === "text" ? [block.text] : []) : [];
	});
	expect(partials).toEqual(expect.arrayContaining(["开头", "开头中间"]));
	expect(model.requests).toHaveLength(2);
});
