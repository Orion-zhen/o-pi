import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import type { EngineMessage } from "../../src/gui/shared/protocol/connection.ts";
import { GuiReceiver } from "../../src/gui/shared/protocol/sync.ts";
import type { ActionRequest, BoundAction } from "../../src/protocol/actions.ts";
import type { SessionDialog } from "../../src/protocol/dialogs.ts";
import type { QueryRequest, WorkspaceQuery } from "../../src/protocol/queries.ts";
import type { SessionSnapshot } from "../../src/protocol/session-snapshot.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { useTempDir } from "../helpers/lifecycle.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { startModelServer } from "../helpers/model-server.ts";
import { expectMissing, requireWriteApproval } from "../host/fixtures.ts";
import { fileTurns, startAndroidModel } from "./model.ts";

const temp = useTempDir("opi-android-engine-");

async function openEngine(cwd: string) {
	await promisify(execFile)("bun", ["scripts/build/android-engine.mjs", temp.path]);
	const script = join(temp.path, "host.mjs");
	await writeFile(script, `import { startEngine } from "./app/engine.mjs";
const engine = startEngine(process.cwd(), event => process.send({ system: event }));
const post = json => process.send(JSON.parse(json));
let page = engine.connect(post);
process.on("message", async message => {
	if (message === "close") return page.close();
	if (message === "connect") { page = engine.connect(post); return; }
	if (message.stop) return engine.stop(message.stop);
	if (message.url) {
		const response = await engine.file(new Request(message.url, { headers: { range: "bytes=1-4" } }));
		return process.send({ system: { status: response.status, text: await response.text() } });
	}
	page.receive(message);
});`);
	// 临时目录内的写入免审批，不能把整个工作区放在 TMPDIR 下。
	const tmp = join(temp.path, "tmp");
	await mkdir(tmp);
	const child = fork(script, [], {
		cwd, execArgv: [], windowsHide: true, timeout: 10_000,
		env: { PATH: temp.path, HOME: temp.path, USERPROFILE: temp.path, TMPDIR: tmp, TMP: tmp, TEMP: tmp, PI_OFFLINE: "1" },
	});
	const exited = once(child, "exit");
	onTestFinished(async () => { child.kill(); await exited; });
	let receiver = new GuiReceiver();
	const replies = new Map<number, EngineMessage>();
	let sessionId: string | null = null;
	let snapshot: SessionSnapshot | null = null;
	let dialog: SessionDialog | undefined;
	const system: Record<string, unknown>[] = [];
	child.on("message", (message: EngineMessage | { system: Record<string, unknown> }) => {
		if ("system" in message) { system.push(message.system); return; }
		if (message.kind !== "delivery") return replies.set(message.id, message);
		for (const item of message.value.events) {
			const event = receiver.accept(item);
			if (event.type === "selected") sessionId = event.session?.id ?? null;
			if (event.type === "snapshot") snapshot = event.value;
			if (event.type === "dialogs") dialog = event.value[0];
		}
		child.send(JSON.stringify({ kind: "ack", id: message.value.id }));
	});
	let nextId = 0;
	function request(message: { kind: "action"; value: ActionRequest } | { kind: "query"; value: QueryRequest }) {
		const id = ++nextId;
		child.send(JSON.stringify({ ...message, id }));
		return () => replies.get(id);
	}
	function dispatch(value: BoundAction) {
		if (!sessionId) throw new Error("缺少当前会话");
		return request({ kind: "action", value: { sessionId, value } });
	}
	return {
		snapshot: () => snapshot, dialog: () => dialog, dispatch, system,
		query: (value: WorkspaceQuery) => request({ kind: "query", value: { sessionId: null, value } }),
		file: (url: string) => child.send({ url }),
		close: () => child.send("close"),
		connect() {
			receiver = new GuiReceiver();
			nextId = 0;
			replies.clear();
			sessionId = null;
			snapshot = null;
			child.send("connect");
		},
		stop: (id = sessionId) => child.send({ stop: id }),
		prompt: (text: string) => dispatch({ action: "prompt", text, images: [], files: [], behavior: "steer" }),
		async choose(value: string) {
			if (!dialog) throw new Error("没有待处理的对话框");
			await expect.poll(dispatch({ action: "dialog", id: dialog.id, value })).toMatchObject({ kind: "result" });
		},
	};
}

it("启动时选择不信任项目后仍可浏览和预览工作区文件", async () => {
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	await writeConfigs(agent, { resources: { default_project_trust: "ask" } });
	await mkdir(join(cwd, ".pi"), { recursive: true });
	await writeFile(join(cwd, ".pi", "SYSTEM.md"), "TRUSTED_ONLY");
	await writeFile(join(cwd, "示例.txt"), "来自手机的正文\n");
	const pdf = await readFile("tests/harness/tools/files/fixtures/read/two-page.pdf");
	await writeFile(join(cwd, "示例.pdf"), pdf);
	const { dialog, choose, snapshot, query, file, system } = await openEngine(cwd);
	await expect.poll(dialog).toMatchObject({ title: `信任项目：${cwd}` });
	await choose("不信任项目");
	await expect.poll(snapshot).toMatchObject({ cwd });
	await expect.poll(query({ query: "workspaceFiles", cwd, path: "" })).toMatchObject({
		kind: "result", value: expect.arrayContaining([expect.objectContaining({ name: "示例.txt" })]),
	});
	await expect.poll(query({ query: "previewFile", cwd, path: "示例.txt" })).toMatchObject({
		kind: "result", value: { content: { kind: "text", text: "来自手机的正文\n" } },
	});
	const preview = query({ query: "previewFile", cwd, path: "示例.pdf" });
	await expect.poll(preview).toMatchObject({ kind: "result", value: { content: { kind: "pdf", mime: "application/pdf", size: pdf.length } } });
	const reply = preview();
	if (reply?.kind !== "result") throw new Error("未获得预览地址");
	const { clientId, token } = (reply.value as { content: { clientId: string; token: string } }).content;
	file(`https://appassets.androidplatform.net/api/file?client=${clientId}&token=${token}`);
	await expect.poll(() => system).toContainEqual({ status: 206, text: "PDF-" });
});

it("停止流式回复后可以继续对话", async () => {
	const chunks = ["开头", "中间", "结尾"];
	const model = await startModelServer(() => ({ text: "", chunks, intervalMs: 250 }));
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	await mkdir(cwd);
	await configureModel(agent, model.url, "local");
	const { snapshot, dispatch, prompt } = await openEngine(cwd);
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	const assistants = () => snapshot()?.entries.flatMap(entry => entry.messages).filter(m => m.role === "assistant");
	prompt("先中断");
	await expect.poll(() => snapshot()?.streamingMessage).toMatchObject({ content: [{ text: "开头" }] });
	await expect.poll(dispatch({ action: "abort" })).toMatchObject({ kind: "result" });
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }]);
	await expect.poll(() => snapshot()?.running).toBe(false);
	prompt("完整输出");
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }, { stopReason: "stop", content: [{ text: chunks.join("") }] }]);
});

it("页面断开后可以从服务停止任务，后台完成时只发出一次静默提醒", async () => {
	const model = await startModelServer(() => ({ text: "", chunks: ["第一段", "第二段"], intervalMs: 300 }));
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	await mkdir(cwd);
	await configureModel(agent, model.url, "local");
	const { snapshot, prompt, system, close, connect, stop } = await openEngine(cwd);
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	const sessionId = snapshot()?.sessionId;
	const active = expect.objectContaining({ kind: "tasks", awake: true, tasks: [expect.objectContaining({ sessionId, state: "running" })] });
	prompt("后台中断");
	await expect.poll(() => system).toContainEqual(active);
	close();
	stop();
	await expect.poll(() => system.at(-1)).toEqual({ kind: "tasks", tasks: [], awake: false });
	connect();
	await expect.poll(() => snapshot()?.entries.at(-1)?.messages.at(-1)).toMatchObject({ stopReason: "aborted" });
	prompt("后台完成");
	await expect.poll(() => system.at(-1)).toEqual(active);
	close();
	const completed = expect.objectContaining({ kind: "completed", sessionId, silent: true, title: "OPi 任务完成", path: expect.any(String) });
	await expect.poll(() => system, { timeout: 3000 }).toContainEqual(completed);
	expect(system.filter(item => item.kind === "completed")).toHaveLength(1);
});

it("页面重建后复用请求编号，旧页面的生成结果不覆盖新页面的查询", async () => {
	const model = await startModelServer(() => ({ text: "", chunks: ["第一段", "第二段"], intervalMs: 300 }));
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	await mkdir(cwd);
	await configureModel(agent, model.url, "local");
	const { snapshot, prompt, close, connect, query } = await openEngine(cwd);
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	prompt("继续生成");
	await expect.poll(() => snapshot()?.streamingMessage).toMatchObject({ content: [{ text: "第一段" }] });
	close();
	connect();
	await expect.poll(snapshot).toMatchObject({ cwd, running: true });
	const files = query({ query: "workspaceFiles", cwd, path: "" });
	await expect.poll(files).toMatchObject({ kind: "result", value: [] });
	await expect.poll(snapshot).toMatchObject({ running: false });
	await expect.poll(query({ query: "workspaceFiles", cwd, path: "" })).toMatchObject({ kind: "result" });
	expect(files()).toMatchObject({ kind: "result", value: [] });
});

it("并行会话中停止首个任务不影响另一个任务和唤醒状态", async () => {
	const model = await startModelServer(() => ({ text: "", chunks: ["开始", "结束"], intervalMs: 2000 }));
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const other = join(temp.path, "other");
	const agent = join(temp.path, ".pi", "agent");
	await mkdir(cwd);
	await mkdir(other);
	await configureModel(agent, model.url, "local");
	const { snapshot, dispatch, prompt, system, stop } = await openEngine(cwd);
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	const first = snapshot()?.sessionId;
	prompt("第一个任务");
	await expect.poll(snapshot).toMatchObject({ running: true });
	await expect.poll(dispatch({ action: "workspace", path: other })).toMatchObject({ kind: "result" });
	await expect.poll(snapshot).toMatchObject({ cwd: other, canSubmit: true });
	const second = snapshot()?.sessionId;
	prompt("第二个任务");
	await expect.poll(() => system.at(-1)).toMatchObject({ awake: true, tasks: [{ sessionId: first }, { sessionId: second }] });
	stop(first);
	await expect.poll(() => system.at(-1)).toMatchObject({ awake: true, tasks: [{ sessionId: second }] });
	stop(second);
	await expect.poll(() => system.at(-1)).toEqual({ kind: "tasks", awake: false, tasks: [] });
});

it("读取文件后拒绝写入，再次请求并允许一次后才保存结果", async () => {
	const sample = randomUUID();
	const model = await startAndroidModel(fileTurns(sample));
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	const output = join(cwd, "结果.txt");
	await mkdir(cwd);
	await writeFile(join(cwd, "输入.txt"), `私有输入：${sample}`);
	await configureModel(agent, model.url, "local");
	await requireWriteApproval(agent);
	const { snapshot, dialog, choose, prompt, system } = await openEngine(cwd);
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	for (const [text, value] of [["读取输入并写入结果", "Deny"], ["再次请求写入", "Allow once"]] as const) {
		const reply = prompt(text);
		await expect.poll(dialog).toMatchObject({ kind: "toolApproval", approval: { tool: "write", detail: { path: output, content: `核对完成\n${sample}` } } });
		await expect.poll(() => system).toContainEqual(expect.objectContaining({ kind: "approval", title: "OPi 需要审批", silent: false }));
		await expect.poll(() => system.at(-1)).toMatchObject({ kind: "tasks", awake: false, tasks: [{ state: "waiting" }] });
		await expectMissing(output);
		await choose(value);
		await expect.poll(reply).toMatchObject({ kind: "result" });
		await expect.poll(dialog).toBeUndefined();
		if (value === "Deny") await expectMissing(output);
	}
	await expect.poll(() => snapshot()?.entries.at(-1)?.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ text: "已写入结果。" }] });
	expect(await readFile(output, "utf8")).toBe(`核对完成\n${sample}`);
});
