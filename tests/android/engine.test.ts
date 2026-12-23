import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import type { EngineMessage } from "../../src/gui/shared/protocol/connection.ts";
import { GuiReceiver } from "../../src/gui/shared/protocol/sync.ts";
import type { ClientAction } from "../../src/protocol/actions.ts";
import type { SessionDialog } from "../../src/protocol/dialogs.ts";
import type { WorkspaceQuery } from "../../src/protocol/queries.ts";
import type { SessionSnapshot } from "../../src/protocol/session-snapshot.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { useTempDir } from "../helpers/lifecycle.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { startModelServer } from "../helpers/model-server.ts";
import { expectMissing, requireWriteApproval } from "../host/fixtures.ts";
import { fileTurns, startAndroidModel } from "./model.ts";

const temp = useTempDir("opi-android-engine-");

async function openEngine(cwd: string, agent: string) {
	await promisify(execFile)("bun", ["run", "build:android-engine", temp.path]);
	const script = join(temp.path, "host.mjs");
	await writeFile(script, `import { startEngine } from "./app/engine.mjs";
process.on("message", startEngine(process.cwd(), json => process.send(JSON.parse(json))));`);
	// 临时目录内的写入免审批，不能把整个工作区放在 TMPDIR 下。
	const tmp = join(temp.path, "tmp");
	await mkdir(tmp);
	const child = fork(script, [], {
		cwd, execArgv: [], windowsHide: true, timeout: 10_000,
		env: { PATH: temp.path, HOME: temp.path, USERPROFILE: temp.path, TMPDIR: tmp, TMP: tmp, TEMP: tmp, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1" },
	});
	const exited = once(child, "exit");
	onTestFinished(async () => { child.kill(); await exited; });
	const receiver = new GuiReceiver();
	const replies = new Map<number, EngineMessage>();
	let sessionId: string | null = null;
	let snapshot: SessionSnapshot | null = null;
	let dialog: SessionDialog | undefined;
	child.on("message", (message: EngineMessage) => {
		if (message.kind !== "delivery") return replies.set(message.id, message);
		if (message.value.kind !== "frame") return;
		for (const item of message.value.events) {
			const event = receiver.accept(item);
			if (event.type === "selected") sessionId = event.session?.id ?? null;
			if (event.type === "snapshot") snapshot = event.value;
			if (event.type === "dialogs") dialog = event.value[0];
		}
		child.send(JSON.stringify({ kind: "ack", id: message.value.id }));
	});
	child.send(JSON.stringify({ kind: "subscribe" }));
	let nextId = 0;
	function request(value: ClientAction | WorkspaceQuery) {
		const id = ++nextId;
		const kind = "action" in value ? "action" : "query";
		child.send(JSON.stringify({ kind, id, value: { sessionId: kind === "action" ? sessionId : null, value } }));
		return () => replies.get(id);
	}
	return {
		snapshot: () => snapshot, dialog: () => dialog, request,
		prompt: (text: string) => request({ action: "prompt", text, images: [], files: [], behavior: "steer" }),
		async choose(value: string) {
			if (!dialog) throw new Error("没有待处理的对话框");
			await expect.poll(request({ action: "dialog", id: dialog.id, value })).toMatchObject({ kind: "result" });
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
	const { dialog, choose, snapshot, request } = await openEngine(cwd, agent);
	await expect.poll(dialog).toMatchObject({ title: `信任项目：${cwd}` });
	await choose("不信任项目");
	await expect.poll(snapshot).toMatchObject({ cwd });
	await expect.poll(request({ query: "workspaceFiles", cwd, path: "" })).toMatchObject({
		kind: "result", value: expect.arrayContaining([expect.objectContaining({ name: "示例.txt" })]),
	});
	await expect.poll(request({ query: "previewFile", cwd, path: "示例.txt" })).toMatchObject({
		kind: "result", value: { content: { kind: "text", text: "来自手机的正文\n" } },
	});
});

it("停止流式回复后可以继续对话", async () => {
	const chunks = ["开头", "中间", "结尾"];
	const model = await startModelServer(() => ({ text: "", chunks, intervalMs: 250 }));
	onTestFinished(model.close);
	const cwd = join(temp.path, "workspace");
	const agent = join(temp.path, ".pi", "agent");
	await mkdir(cwd);
	await configureModel(agent, model.url, "local");
	const { snapshot, request, prompt } = await openEngine(cwd, agent);
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	const assistants = () => snapshot()?.entries.flatMap(entry => entry.messages).filter(m => m.role === "assistant");
	prompt("先中断");
	await expect.poll(() => snapshot()?.streamingMessage).toMatchObject({ content: [{ text: "开头" }] });
	await expect.poll(request({ action: "abort" })).toMatchObject({ kind: "result" });
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }]);
	await expect.poll(() => snapshot()?.running).toBe(false);
	prompt("完整输出");
	await expect.poll(assistants).toMatchObject([{ stopReason: "aborted" }, { stopReason: "stop", content: [{ text: chunks.join("") }] }]);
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
	const { snapshot, dialog, choose, prompt } = await openEngine(cwd, agent);
	await expect.poll(snapshot).toMatchObject({ canSubmit: true });
	for (const [text, value] of [["读取输入并写入结果", "Deny"], ["再次请求写入", "Allow once"]] as const) {
		const reply = prompt(text);
		await expect.poll(dialog).toMatchObject({ kind: "toolApproval", approval: { tool: "write", detail: { path: output, content: `核对完成\n${sample}` } } });
		await expectMissing(output);
		await choose(value);
		await expect.poll(reply).toMatchObject({ kind: "result" });
		await expect.poll(dialog).toBeUndefined();
		if (value === "Deny") await expectMissing(output);
	}
	await expect.poll(() => snapshot()?.entries.at(-1)?.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ text: "已写入结果。" }] });
	expect(await readFile(output, "utf8")).toBe(`核对完成\n${sample}`);
});
