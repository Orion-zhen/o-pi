import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SessionManager as PiSessionManager } from "@earendil-works/pi-coding-agent";
import { assert, expect, it, onTestFinished } from "vitest";
import { SessionManager as OpiSessionManager } from "../../../../src/harness/session/history/manager.ts";
import { configureModel } from "../../../gui/helpers/model-fixture.ts";
import { writeConfigs } from "../../../helpers/configs.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { startModelServer, type ModelRequest } from "../../../helpers/model-server.ts";
import { openTestSession } from "../../../helpers/session.ts";

const temp = useTempDir("opi-pi-compat-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SUBAGENT_CHILD");
const keepRecentTokens = 256;
// 让压缩保留区从本轮用户消息开始，覆盖完整的调用和结果。
const readPrompt = "READ_FILE" + " keep".repeat(300);
type History = PiSessionManager | OpiSessionManager;

async function open(history: History) {
	if (history instanceof OpiSessionManager) {
		const { session, dispose } = await openTestSession(history);
		return { session, compact: () => session.recovery.compact(), [Symbol.asyncDispose]: dispose };
	}
	const { createAgentSession, SettingsManager } = await import("@earendil-works/pi-coding-agent");
	const { session } = await createAgentSession({
		sessionManager: history, tools: ["read"],
		settingsManager: SettingsManager.inMemory({
			defaultProvider: "fixture", defaultModel: "test", defaultThinkingLevel: "off",
			cacheWarming: "off", compaction: { enabled: false, keepRecentTokens },
		}),
	});
	return { session, compact: () => session.compact(), async [Symbol.asyncDispose]() { session.dispose(); } };
}

function leaf(history: History) {
	const id = history.getLeafId();
	assert(id);
	return id;
}

async function start(history: History) {
	await using runtime = await open(history);
	runtime.session.setThinkingLevel("low");
	await runtime.session.prompt("COMMON_HISTORY");
	const fork = leaf(history);
	await runtime.session.prompt("ORIGINAL_BRANCH");
	return { fork, original: leaf(history) };
}

async function branchAndCompact(history: History, fork: string) {
	history.branch(fork);
	await using runtime = await open(history);
	expect(runtime.session.thinkingLevel).toBe("low");
	await runtime.session.prompt(readPrompt);
	history.appendCustomMessageEntry("note", "RAW_NOTE", false);
	const note = leaf(history);
	if (history instanceof OpiSessionManager) history.omitFromContext(note);
	else history.appendContextEdit(note, { content: "EDITED_NOTE" });
	await runtime.compact();
	return note;
}

function checkContinuation({ messages }: ModelRequest, edited: boolean) {
	const callId = messages.find(message => message.role === "tool")?.tool_call_id;
	assert.isString(callId);
	const user = (text: string) => ({ role: "user", content: [{ type: "text", text: expect.stringContaining(text) }] });
	expect(messages.filter(message => message.role !== "system")).toMatchObject([
		user("HISTORY_SUMMARY"),
		user(readPrompt),
		{ role: "assistant", tool_calls: [{ id: callId, function: { name: "read" } }] },
		{ role: "tool", tool_call_id: callId, content: expect.stringContaining("FILE_CONTENT") },
		{ role: "assistant", content: "READ_COMPLETE" },
		...(edited ? [user("EDITED_NOTE")] : []),
		user("CONTINUE_BRANCH"),
	]);
	expect(JSON.stringify(messages)).not.toMatch(/COMMON_HISTORY|ORIGINAL_BRANCH|RAW_NOTE/);
}

it.runIf(process.env.OPI_TEST_PI === "1").each([
	{ first: "Pi", second: "opi" }, { first: "opi", second: "Pi" },
] as const)("$first → $second → $first 续聊，保留兄弟分支并回放压缩和上下文编辑", async ({ first, second }) => {
	setTestHome(temp.path);
	process.env.PI_OFFLINE = "1";
	delete process.env.PI_SUBAGENT_CHILD;
	const agentDir = process.env.PI_CODING_AGENT_DIR = join(temp.path, ".pi", "agent");
	const cwd = join(temp.path, "workspace");
	await mkdir(cwd);
	await writeFile(join(cwd, "input.txt"), "FILE_CONTENT");
	const server = await startModelServer(({ messages, tools }) => {
		if (!tools?.length) return { text: "HISTORY_SUMMARY" };
		if (JSON.stringify(messages.at(-1)).includes(readPrompt)) return { tool: "read", args: { path: "input.txt" } };
		return { text: messages.at(-1)?.role === "tool" ? "READ_COMPLETE" : "REPLY" };
	});
	onTestFinished(server.close);
	await configureModel(agentDir, server.url, "fixture", {
		reasoning: true, settings: { default_tools: ["read"], default_thinking_level: "off" },
	});
	await chmod(join(agentDir, "models.json"), 0o600);
	await writeConfigs(agentDir, { session: { cache_warming: "off", compaction: { enabled: false, keep_recent_tokens: keepRecentTokens } } });
	for (const name of ["auto-title", "discord-presence"]) await writeFile(join(agentDir, "configs", name + ".jsonc"), '{"enabled":false}');

	const { SessionManager: Pi } = await import("@earendil-works/pi-coding-agent");
	const managers = { Pi, opi: OpiSessionManager };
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
		await runtime.session.prompt("CONTINUE_BRANCH");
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
