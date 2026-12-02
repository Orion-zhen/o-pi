import { getSystemMessageText, type Api, type Message, type Model } from "@earendil-works/pi-ai";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { expect, it, vi } from "vitest";
import pruneExtension from "../../../src/harness/extensions/prune.ts";
import { countTextTokensSync } from "../../../src/harness/token-counter/count.ts";
import { deferred } from "../../helpers/async.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { assistant, model, toolResult, user } from "./fixtures.ts";

const prompt = "Inspect the repository.";
const read = { name: "read", description: "Read a file", parameters: Type.Object({ path: Type.String() }) };
const call = (path: string) => ({ type: "toolCall" as const, id: `read-${path}`, name: "read", arguments: { path } });
const text = (text: string) => ({ type: "text" as const, text });

function start(...messages: Message[]) {
	const sessionManager = SessionManager.inMemory();
	const append = (...batch: Message[]) => { for (const message of batch) sessionManager.appendMessage(message); };
	append(...messages);
	const notify = vi.fn(), waitForIdle = vi.fn(async () => {});
	const { commands, handlers } = registerExtension(pruneExtension, {
		appendEntry: sessionManager.appendCustomEntry.bind(sessionManager),
		getActiveTools: () => ["read"], getAllTools: () => [read, { ...read, name: "write" }],
	});
	const ctx = { mode: "rpc", sessionManager, ui: { notify }, waitForIdle, getSystemPrompt: () => prompt };
	const command = commands.get("prune"), context = handlers.get("context");
	if (!command || !context) throw new Error("Missing prune command or context hook");
	return { sessionManager, append, notify, waitForIdle,
		run: (args: string, model?: Model<Api>) => command(args, { ...ctx, model }),
		expectContext: async (expected: Message[]) => {
			const messages = sessionManager.buildSessionProjection().messages;
			const result = await context({ type: "context", messages }, ctx);
			expect<unknown>(result === undefined ? { messages } : result).toEqual({ messages: expected });
		},
	};
}

it("/prune 移除大段工具输出；旧会话的报价包含当前提示词和活动工具", async () => {
	const question = user("inspect"), answer = assistant([text("Found the issue.")]);
	const { run, notify, expectContext } = start(question, assistant([call("app.ts")]), toolResult("read-app.ts", "file contents\n".repeat(200)), answer);
	await run("", model);
	const count = (s: string) => countTextTokensSync(s, { modelId: model.id }).tokens;
	const kept = count(prompt) + count(JSON.stringify([read])) + count("inspect") + count("Found the issue.");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining(`-> ${kept} tokens`), "info");
	await expectContext([question, answer]);
});

it.each([model, OPENAI_MODELS["gpt-4o"]])("$id 按模型实际重放的系统消息和工具变更报价", async current => {
	const grep = { ...read, name: "grep" };
	const initial = { role: "system" as const, content: prompt, sections: { project: "Old rules" }, toolsAdded: [read], timestamp: 0 };
	const update = { role: "system" as const, content: "", sections: { project: "New rules" }, toolsAdded: [grep], toolsRemoved: [{ name: "read" }], timestamp: 4 };
	const { run, notify } = start(initial, user("inspect"), assistant([call("app.ts")]), toolResult("read-app.ts", "output\n".repeat(200)), assistant([text("Done.")]), update);
	await run("", current);
	const count = (s: string) => countTextTokensSync(s, { modelId: current.id }).tokens;
	const system = current === model
		? count(getSystemMessageText(initial)) + count(JSON.stringify([read])) + count(getSystemMessageText(update)) + count(JSON.stringify(update.toolsRemoved))
		: count(getSystemMessageText({ ...initial, sections: update.sections }));
	const kept = system + count(JSON.stringify([grep])) + count("inspect") + count("Done.");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining(`-> ${kept} tokens`), "info");
});

it("少量工具输出后的长对话已被缓存时，/prune 保留原上下文且不写记录", async () => {
	const messages = [user("read the version"), assistant([call("VERSION")]), toolResult("read-VERSION", "1.2"), assistant([text("Version 1.2.")]),
		user("Review these changes:\n" + "updated line\n".repeat(700)), assistant([text("Reviewed.")], 2200)];
	const { sessionManager, run, notify, expectContext } = start(...messages);
	const leaf = sessionManager.getLeafId();
	await run("", model);
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("Kept context"), "info");
	expect(sessionManager.getLeafId()).toBe(leaf);
	await expectContext(messages);
});

it("force 只影响已完成的事务；新调用仍可见，连续 restore 逐次恢复原始图文", async () => {
	const userImage = { type: "image" as const, mimeType: "image/gif", data: "R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=" };
	const toolImage = { type: "image" as const, mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
	const compare = user([text("Compare the diagrams."), userImage]), answer = assistant([text("They match.")]);
	const first = [compare, assistant([call("diagram.png")]), toolResult("read-diagram.png", [toolImage]), answer];
	const question = user("Check the notes too."), intro = text("Reading the notes."), done = assistant([text("No differences.")]);
	const reading = assistant([{ type: "thinking", thinking: "Check the file" }, intro, call("notes.md")]);
	const second = [question, reading, toolResult("read-notes.md", "Notes"), done];
	const original = structuredClone([...first, ...second]);
	const { append, run, expectContext } = start(...first);

	await run("force");
	await expectContext([compare, answer]);
	append(...second);
	await expectContext([compare, answer, ...second]);
	await run("force");
	await expectContext([compare, answer, question, { ...reading, content: [intro] }, done]);
	await run("restore");
	await expectContext([compare, answer, ...second]);
	await run("restore");
	await expectContext(original);
});

it("压缩移除部分已裁剪事务后，restore 报错且不写入部分恢复", async () => {
	const { sessionManager, append, run, notify } = start(user("Read a"), assistant([call("a")]), toolResult("read-a", "A"), assistant([text("Done.")]));
	const firstKept = sessionManager.appendMessage(user("Read b too"));
	append(assistant([call("b")]), toolResult("read-b", "B"), assistant([text("Done.")]));
	await run("force");
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("Force-pruned 2 calls"), "info");
	const compacted = sessionManager.appendCompaction("Read a", firstKept, 300);
	await run("restore");
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("compaction removed"), "error");
	expect(sessionManager.getLeafId()).toBe(compacted);
});

it("连续提交两次 force，等待在途工具完成后只裁剪一次", async () => {
	const question = user("Read a"), answer = assistant([text("Done.")]);
	const { append, waitForIdle, run, notify, expectContext } = start(question, assistant([call("a")]));
	const waiting = deferred<void>(), idle = deferred<void>();
	waitForIdle.mockImplementation(async () => { waiting.resolve(); await idle.promise; });
	const commands = Promise.all([run("force"), run("force")]);
	await waiting.promise;
	expect(waitForIdle).toHaveBeenCalledTimes(1);
	append(toolResult("read-a", "A"), answer);
	idle.resolve();
	await commands;
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("Force-pruned 1 calls"), "info");
	expect(notify).toHaveBeenLastCalledWith("No completed tool transactions to prune.", "info");
	await expectContext([question, answer]);
});
