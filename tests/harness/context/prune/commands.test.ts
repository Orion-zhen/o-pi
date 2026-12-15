import { getSystemMessageText, type Message } from "@earendil-works/pi-ai";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import { Type } from "typebox";
import { expect, it, onTestFinished, vi } from "vitest";
import { pruneCommand } from "../../../../src/harness/context/prune/command.ts";
import { countTextTokensSync } from "../../../../src/harness/context/token-counter.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";
import { openTestSession } from "../../../helpers/session.ts";
import { assistant, model, toolResult, user } from "./fixtures.ts";

const temp = useTempDir("opi-prune-");
useTestConfigs();
const read = { name: "read", description: "Read a file", parameters: Type.Object({ path: Type.String() }) };
const call = (path: string) => ({ type: "toolCall" as const, id: `read-${path}`, name: "read", arguments: { path } });
const text = (text: string) => ({ type: "text" as const, text });

async function start(...messages: Message[]) {
	const manager = SessionManager.create(temp.path);
	for (const message of messages) manager.appendMessage(message);
	const { session, dispose } = await openTestSession(manager);
	onTestFinished(dispose);
	const ctx = session.tools.context();
	const notify = vi.spyOn(ctx.ui, "notify");
	const { handler } = pruneCommand(session);
	return { session, notify, run: (args: string, current: typeof session.model = model) => handler(args, { ...ctx, model: current }) };
}

it.each([model, OPENAI_MODELS["gpt-4o"]])("$id 裁剪大段输出，按模型回放的系统消息和工具变更报价", async current => {
	const grep = { ...read, name: "grep" };
	const initial = { role: "system" as const, content: "Inspect the repository.", sections: { project: "Old rules" }, toolsAdded: [read], timestamp: 0 };
	const update = { role: "system" as const, content: "", sections: { project: "New rules" }, toolsAdded: [grep], toolsRemoved: [{ name: "read" }], timestamp: 4 };
	const question = user("inspect"), answer = assistant([text("Done.")]);
	const { run, notify, session } = await start(initial, question, assistant([call("app.ts")]), toolResult("read-app.ts", "output\n".repeat(200)), answer, update);
	await run("", current);
	const count = (s: string) => countTextTokensSync(s, { modelId: current.id }).tokens;
	const system = current === model
		? count(getSystemMessageText(initial)) + count(JSON.stringify([read])) + count(getSystemMessageText(update)) + count(JSON.stringify(update.toolsRemoved))
		: count(getSystemMessageText({ ...initial, sections: update.sections }));
	const kept = system + count(JSON.stringify([grep])) + count("inspect") + count("Done.");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining(`-> ${kept} tokens`), "info");
	expect(session.messages).toEqual([initial, question, answer, update]);
});

it("长前缀可复用时，/prune 移除调用和思考，保留助手正文", async () => {
	const question = user("Review these changes:\n" + "updated line\n".repeat(180));
	const intro = text("Checking the file.");
	const reading = assistant([{ type: "thinking", thinking: "Check the file" }, intro, call("app.ts")]);
	const answer = assistant([text("Done.")], 540);
	const { session, run } = await start(question, reading, toolResult("read-app.ts", "output\n".repeat(100)), answer);
	await run("");
	expect(session.messages).toEqual([question, { ...reading, content: [intro] }, answer]);
});

it("/prune 保留已缓存的长对话，force 才移除小段工具输出", async () => {
	const question = user("read the version"), answer = assistant([text("Version 1.2.")]);
	const followup = user("Review these changes:\n" + "updated line\n".repeat(700)), done = assistant([text("Reviewed.")], 2200);
	const messages = [question, assistant([call("VERSION")]), toolResult("read-VERSION", "1.2"), answer, followup, done];
	const { session, run, notify } = await start(...messages);
	await run("");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("Kept context"), "info");
	expect(session.messages).toEqual(messages);
	await run("force");
	expect(session.messages).toEqual([question, answer, followup, done]);
});

it("压缩后只裁剪摘要之后的完整工具调用", async () => {
	const { session, run, notify } = await start(user("Read a"), assistant([call("a")]), toolResult("read-a", "A"), assistant([text("Done.")]));
	const manager = session.sessionManager;
	const question = manager.appendMessage(user("Read b and c"));
	manager.appendMessage(assistant([call("b"), call("c")]));
	manager.appendMessage(toolResult("read-b", "B"));
	manager.appendMessage(toolResult("read-c", "C"));
	const answer = manager.appendMessage(assistant([text("Done.")]));
	manager.appendCompaction({ summary: "Read a", firstKeptEntryId: question.id, tokensBefore: 300 });
	session.refreshContext();
	await run("force");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("Force-pruned 2 calls"), "info");
	expect(session.messages).toMatchObject([{ role: "compactionSummary", summary: "Read a" }, question.message, answer.message]);
});
