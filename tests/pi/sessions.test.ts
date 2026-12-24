import { chmod, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createAgentSession, SessionManager as PiSessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { assert, expect, it, onTestFinished } from "vitest";
import { pruneCommand } from "../../src/harness/context/prune/command.ts";
import { SessionManager as OpiSessionManager } from "../../src/harness/session/history/manager.ts";
import { configureModel } from "../helpers/model-fixture.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { startModelServer, type ModelRequest } from "../helpers/model-server.ts";
import { openTestSession } from "../helpers/session.ts";
import { directions, usePiWorkspace } from "./workspace.ts";

const workspace = usePiWorkspace();
const keepRecentTokens = 256;
// 让压缩保留区从本轮用户消息开始，覆盖完整的调用和结果。
const readPrompt = "READ_FILE" + " keep".repeat(300);
type History = PiSessionManager | OpiSessionManager;

async function openOpi(history: OpiSessionManager) {
	const { session, dispose } = await openTestSession(history);
	return { session, prompt: (text: string) => session.prompt(text, "followUp"), compact: () => session.recovery.compact(), [Symbol.asyncDispose]: dispose };
}

async function open(history: History) {
	if (history instanceof OpiSessionManager) return openOpi(history);
	const { session } = await createAgentSession({
		sessionManager: history, tools: ["read"],
		settingsManager: SettingsManager.inMemory({
			defaultProvider: "fixture", defaultModel: "test", defaultThinkingLevel: "off",
			cacheWarming: "off", compaction: { enabled: false, keepRecentTokens },
		}),
	});
	return { session, prompt: (text: string) => session.prompt(text), compact: () => session.compact(), async [Symbol.asyncDispose]() { session.dispose(); } };
}

function leaf(history: History) {
	const id = history.getLeafId();
	assert(id);
	return id;
}

async function start(history: History) {
	await using runtime = await open(history);
	runtime.session.setThinkingLevel("low");
	await runtime.prompt("COMMON_HISTORY");
	const fork = leaf(history);
	await runtime.prompt("ORIGINAL_BRANCH");
	return { fork, original: leaf(history) };
}

async function branchAndCompact(history: History, fork: string) {
	history.branch(fork);
	await using runtime = await open(history);
	expect(runtime.session.thinkingLevel).toBe("low");
	await runtime.prompt(readPrompt);
	history.appendCustomMessageEntry("note", "RAW_NOTE", false);
	const note = leaf(history);
	if (history instanceof OpiSessionManager) history.appendContextEdits([{ targetId: note, replacement: null }]);
	else history.appendContextEdit(note, { content: "EDITED_NOTE" });
	await runtime.compact();
	return note;
}

function user(text: string) {
	return { role: "user", content: [{ type: "text", text: expect.stringContaining(text) }] };
}

function readTurn(prompt: string, callId: string) {
	return [
		user(prompt),
		{ role: "assistant", tool_calls: [{ id: callId, function: { name: "read" } }] },
		{ role: "tool", tool_call_id: callId, content: expect.stringContaining("FILE_CONTENT") },
		{ role: "assistant", content: "READ_COMPLETE" },
	];
}

function checkContinuation({ messages }: ModelRequest, edited: boolean) {
	const callId = messages.find(message => message.role === "tool")?.tool_call_id;
	assert(callId);
	expect(messages.filter(message => message.role !== "system")).toMatchObject([
		user("HISTORY_SUMMARY"),
		...readTurn(readPrompt, callId),
		...(edited ? [user("EDITED_NOTE")] : []),
		user("CONTINUE_BRANCH"),
	]);
	expect(JSON.stringify(messages)).not.toMatch(/COMMON_HISTORY|ORIGINAL_BRANCH|RAW_NOTE/);
}

async function setup(prompt: string) {
	const { agentDir, cwd } = workspace;
	await writeFile(join(cwd, "input.txt"), "FILE_CONTENT");
	const server = await startModelServer(({ messages, tools }) => {
		if (!tools?.length) return { text: "HISTORY_SUMMARY" };
		if (JSON.stringify(messages.at(-1)).includes(prompt)) return { tool: "read", args: { path: "input.txt" }, thinking: "准备读取" };
		return { text: messages.at(-1)?.role === "tool" ? "READ_COMPLETE" : "REPLY" };
	});
	onTestFinished(server.close);
	await configureModel(agentDir, server.url, "fixture", {
		reasoning: true, settings: { default_tools: ["read"], default_thinking_level: "off" },
	});
	await chmod(join(agentDir, "models.json"), 0o600);
	await writeConfigs(agentDir, { session: { cache_warming: "off", compaction: { enabled: false, keep_recent_tokens: keepRecentTokens } } });
	for (const name of ["auto-title", "discord-presence"]) await writeFile(join(agentDir, "configs", name + ".jsonc"), '{"enabled":false}');
	return server;
}

it("opi 裁剪后 Pi 续聊不回放工具事务，裁剪前的分支仍保留原始调用和结果", async () => {
	const server = await setup("READ_FILE");
	const created = OpiSessionManager.create(workspace.cwd);
	let original: string;
	{
		await using runtime = await openOpi(created);
		const { session } = runtime;
		await runtime.prompt("READ_FILE");
		original = leaf(created);
		await pruneCommand(session).handler("force", session.tools.context());
	}
	const resumed = PiSessionManager.open(created.getSessionFile());
	{
		await using runtime = await open(resumed);
		await runtime.prompt("PI_FOLLOWUP");
	}
	expect(server.requests.at(-1)?.messages.filter(m => m.role !== "system")).toMatchObject([
		user("READ_FILE"), { role: "assistant", content: "READ_COMPLETE" }, user("PI_FOLLOWUP"),
	]);
	resumed.branch(original);
	expect(resumed.buildSessionProjection().messages.some(m => m.role === "toolResult")).toBe(true);
});

it("opi 暂停并恢复工具调用后，Pi 和 opi 依次续聊，只回放一次实际结果", async () => {
	const server = await setup("READ_FILE");
	const created = OpiSessionManager.create(workspace.cwd);
	{
		await using runtime = await openOpi(created);
		const { session } = runtime;
		const unsubscribe = session.subscribe(event => { if (event.type === "message_update") session.pause(); });
		await runtime.prompt("READ_FILE");
		unsubscribe();
		expect(session.canResume).toBe(true);
		expect(created.getLeafEntry()).toMatchObject({ type: "custom", customType: "opi.pause", data: { kind: "tools" } });
		await pruneCommand(session).handler("force", session.tools.context());
		expect(session.messages.at(-1)).toMatchObject({ role: "toolResult", details: { status: "paused" } });
		await session.resume();
		expect(session.getLastAssistantText()).toBe("READ_COMPLETE");
	}
	const file = created.getSessionFile();
	assert(file);
	const resumed = await readFile(file, "utf8");
	expect(resumed).toContain("opi.pause");
	{
		await using runtime = await open(PiSessionManager.open(file));
		await runtime.prompt("PI_FOLLOWUP");
	}
	expect((await readFile(file, "utf8")).startsWith(resumed)).toBe(true);
	{
		await using runtime = await openOpi(OpiSessionManager.open(file));
		expect(runtime.session.canResume).toBe(false);
		await runtime.prompt("OPI_FOLLOWUP");
	}
	expect(server.requests).toHaveLength(4);
	const callId = server.requests[1]?.messages.at(-1)?.tool_call_id;
	assert(callId);
	const history = [...readTurn("READ_FILE", callId), user("PI_FOLLOWUP")];
	expect(server.requests[2]?.messages.filter(m => m.role !== "system")).toMatchObject(history);
	expect(server.requests[3]?.messages.filter(m => m.role !== "system")).toMatchObject([
		...history, { role: "assistant", content: "REPLY" }, user("OPI_FOLLOWUP"),
	]);
});

it.each(directions)("$first → $second → $first 续聊，保留兄弟分支并回放压缩和上下文编辑", async ({ first, second }) => {
	const { cwd } = workspace;
	const server = await setup(readPrompt);
	const managers = { Pi: PiSessionManager, opi: OpiSessionManager };
	const created = managers[first].create(cwd);
	const { fork, original } = await start(created);
	const file = created.getSessionFile();
	assert(file);
	const initial = await readFile(file, "utf8");
	expect(initial).toContain("ORIGINAL_BRANCH");

	const middle = managers[second].open(file);
	expect(middle.getSessionDir()).toBe(dirname(file));
	expect(middle.getSessionId()).toBe(created.getSessionId());
	const nextRequest = server.requests.length;
	const note = await branchAndCompact(middle, fork);
	const branched = await readFile(file, "utf8");
	expect(branched.startsWith(initial)).toBe(true);
	for (const request of [server.requests[nextRequest], server.requests.at(-1)]) {
		const messages = JSON.stringify(request?.messages);
		expect(messages).toContain("COMMON_HISTORY");
		expect(messages).not.toContain("ORIGINAL_BRANCH");
	}

	const resumed = managers[first].open(file);
	expect(resumed.getSessionId()).toBe(created.getSessionId());
	expect(resumed.getBranch(original)).toEqual(created.getBranch());
	const branch = resumed.getBranch();
	expect(branch).toEqual(middle.getBranch());
	const common = created.getBranch(fork);
	expect(branch.slice(0, common.length)).toEqual(common);
	expect(branch[common.length]?.parentId).toBe(fork);
	expect(branch[common.length]?.id).not.toBe(created.getBranch()[common.length]?.id);
	expect(resumed.getEntry(note)).toMatchObject({ type: "custom_message", content: "RAW_NOTE" });
	expect(branch).toContainEqual(expect.objectContaining({ type: "context_edit", targetId: note }));
	const compact = branch.find(entry => entry.type === "compaction");
	assert(compact);
	const kept = branch.findLast(entry => entry.type === "message" && entry.message.role === "user");
	expect(compact.firstKeptEntryId).toBe(kept?.id);
	expect(compact.systemMessage?.role).toBe("system");
	const projection = resumed.buildSessionProjection();
	expect(projection.messages[0]).toEqual(compact.systemMessage);
	expect(projection).toMatchObject({ model: { provider: "fixture", modelId: "test" }, thinkingLevel: "low" });

	{
		await using runtime = await open(resumed);
		await runtime.prompt("CONTINUE_BRANCH");
	}
	const request = server.requests.at(-1);
	assert(request);
	checkContinuation(request, second === "Pi");
	const final = await readFile(file, "utf8");
	expect(final.startsWith(branched)).toBe(true);
	const continued = managers[first].open(file).getBranch();
	expect(continued.slice(0, branch.length)).toEqual(branch);
	expect(continued[branch.length]?.parentId).toBe(compact.id);
	expect(continued.at(-1)).toMatchObject({ type: "message", message: { role: "assistant", content: [{ text: "REPLY" }] } });
});
