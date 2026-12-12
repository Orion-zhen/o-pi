import { writeConfigs } from "../../../helpers/configs.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { openFixtureSession, bindProbeTools } from "../../runtime/fixture-session.ts";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getCurrentSystemMessage, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectedRequests } from "../../../fixtures/pi-migration/requests.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-prompt-transcript-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SUBAGENT_CHILD", "PI_CACHE_RETENTION");
let cwd: string;
let agentDir: string;
let callProbe: boolean;
let runtime: Awaited<ReturnType<typeof openFixtureSession>> | undefined;
let server: Awaited<ReturnType<typeof startModelServer>>;

beforeEach(async () => {
	setTestHome(temp.path);
	cwd = path.join(temp.path, "workspace");
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	process.env.PI_CACHE_RETENTION = "long";
	delete process.env.PI_SUBAGENT_CHILD;
	bindProbeTools();
	await mkdir(cwd, { recursive: true });
	await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_ALPHA");
	await mkdir(path.join(agentDir, "configs"), { recursive: true });
	for (const name of ["auto-title", "discord-presence"]) await writeFile(path.join(agentDir, "configs", name + ".jsonc"), '{"enabled":false}');
	callProbe = false;
	server = await startModelServer(() => callProbe && server.requests.length === 1
		? { tool: "probe", args: { value: "sample" } } : { text: "done" });
	await writeConfigs(agentDir, {
		model: { default_provider: "fixture", default_model: "patch", default_thinking_level: "off", retry: { enabled: false } },
		tools: { default_tools: ["probe"] },
		session: { compaction: { enabled: false } },
	});
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
		baseUrl: server.url, api: "openai-completions", apiKey: "fixture",
		models: ["patch", "flat"].map((id) => ({
			id, name: id, reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			compat: { supportsMidConvoSystemMessages: id === "patch", supportsMidConvoToolAdditions: id === "patch" },
		})),
	} } }), { mode: 0o600 });
});

afterEach(async () => {
	await runtime?.dispose();
	runtime = undefined;
	await server.close();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function start(manager = SessionManager.inMemory(cwd)) {
	runtime = await openFixtureSession(manager);
	return runtime;
}

describe("原生会话提示词增量", () => {
	it("相同指令不追加 system 消息，实际请求只包含精简提示词和启用工具规则", async () => {
		const { session } = await start();
		await session.prompt("first");
		const systems = session.messages.filter((message) => message.role === "system");
		await session.prompt("second");
		expect(session.messages.filter((message) => message.role === "system")).toEqual(systems);
		expect(server.requests[1]?.messages.slice(0, server.requests[0]?.messages.length)).toEqual(server.requests[0]?.messages);
		const prompt = getCurrentSystemPrompt(session.messages);
		expect(prompt).toContain("<tool_policy>");
		expect(prompt).toContain("Use probe only for its declared purpose.");
		expect(prompt).not.toContain("Use extra only for its declared purpose.");
		expect(prompt.match(/Workspace:/g)).toHaveLength(1);
		expect(await session.readSystemPrompt()).toBe(prompt);
	});

	it.each(["patch", "flat"])("%s 的首次、工具回调、未变化、更新和原地恢复请求", async id => {
		vi.setSystemTime(new Date(2026, 0, 2, 12));
		const manager = SessionManager.create(cwd, agentDir);
		let host = await start(manager);
		const model = host.services.modelRuntime.getModel("fixture", id);
		if (!model) throw new Error("model missing");
		await host.session.setModel(model);
		callProbe = true;
		await host.session.prompt("probe now");
		await host.session.prompt("unchanged");
		await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_BETA");
		host.session.selection.set("extra", true);
		await host.session.prompt("changed");
		const file = manager.getSessionFile();
		if (!file) throw new Error("缺少会话文件");
		await host.dispose();
		host = await start(SessionManager.open(file));
		await host.session.prompt("resumed");
		const platforms: Partial<Record<NodeJS.Platform, string>> = { linux: "Linux", win32: "Windows", darwin: "macOS" };
		const os = platforms[process.platform] ?? process.platform;
		expect(server.requests).toEqual(expectedRequests(id, manager.getSessionId(), cwd.replaceAll("\\", "/"), os));
	});

	it.each([
		{ leaf: "edited", model: "patch", present: ["EDITED_QUESTION"], absent: ["RAW_QUESTION", "SCRIPT_OUTPUT", "KEPT_QUESTION"] },
		{ leaf: "restored", model: "patch", present: ["EDITED_QUESTION", "SCRIPT_OUTPUT"], absent: ["RAW_QUESTION", "KEPT_QUESTION"] },
		{ leaf: "summary", model: "flat", present: ["EARLIER_WORK", "KEPT_QUESTION", "CUSTOM_NOTICE"], absent: ["RAW_QUESTION", "SCRIPT_OUTPUT"] },
	])("手写旧会话从 $leaf 续聊时的 HTTP 请求", async ({ leaf, model, present, absent }) => {
		const file = path.join(temp.path, "old.jsonl");
		await copyFile(new URL("../../../fixtures/pi-migration/tree.jsonl", import.meta.url), file);
		const manager = SessionManager.open(file, agentDir, cwd);
		manager.branch(leaf);
		const { session } = await start(manager);
		await session.prompt("continue fixture");
		expect(server.requests).toHaveLength(1);
		const request = server.requests[0];
		expect(request?.model).toBe(model);
		const history = JSON.stringify(request?.messages);
		for (const text of present) expect(history).toContain(text);
		for (const text of [...absent, "GUI_ONLY_DIFF"]) expect(history).not.toContain(text);
		const resultIds = request?.messages.filter(m => m.role === "tool").map(m => m.tool_call_id);
		expect(resultIds).toEqual(leaf === "restored" ? ["code"] : []);
	});

	it("无命名预设时，委派指导仍随 subagent 工具启停", async () => {
		const { session } = await start();
		session.selection.set("subagent", true);
		await session.prompt("first");
		const enabled = getCurrentSystemMessage(session.messages)?.sections;
		expect(enabled?.subagent_policy).toBeTruthy();

		session.selection.set("subagent", false);
		await session.prompt("second");
		const disabled = getCurrentSystemMessage(session.messages)?.sections;
		expect(disabled).not.toHaveProperty("subagent_policy");
		expect(disabled?.tool_policy).toBe(enabled?.tool_policy);
	});

	it.each(["patch", "flat"])("%s 模型更新项目规则和工具，不重写已保存的前缀", async (id) => {
		const host = await start();
		const model = host.services.modelRuntime.getModel("fixture", id);
		if (!model) throw new Error("model missing");
		await host.session.setModel(model);
		await host.session.prompt("first");
		const original = structuredClone(host.session.messages);
		await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_BETA");
		host.session.selection.set("extra", true);
		await host.session.prompt("second");
		expect(host.session.messages.slice(0, original.length)).toEqual(original);
		expect(getCurrentSystemPrompt(host.session.messages)).toContain("PROJECT_BETA");
		expect(getCurrentSystemPrompt(host.session.messages)).not.toContain("PROJECT_ALPHA");
		const request = server.requests.at(-1);
		expect(JSON.stringify(request)).toContain("PROJECT_BETA");
		if (id === "patch") expect(request?.messages.slice(0, server.requests[0]?.messages.length)).toEqual(server.requests[0]?.messages);
		else expect(JSON.stringify(request)).not.toContain("PROJECT_ALPHA");
	});

	it("压缩快照恢复后保留项目指令，未变更的段落不再追加", async () => {
		let host = await start();
		await host.session.prompt("first");
		await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_BETA");
		await host.session.prompt("second");
		const manager = host.session.sessionManager;
		const kept = manager.getBranch().findLast((entry) => entry.type === "message" && entry.message.role === "user");
		if (!kept) throw new Error("user entry missing");
		const prompt = getCurrentSystemPrompt(host.session.messages);
		manager.appendCompaction({ summary: "earlier work", firstKeptEntryId: kept.id, tokensBefore: 10000 });
		const entries = manager.getEntries();
		await host.dispose();
		host = await start(SessionManager.inMemory(cwd, entries));
		const count = host.session.messages.filter((message) => message.role === "system").length;
		await host.session.prompt("after compaction");
		expect(getCurrentSystemPrompt(host.session.messages)).toBe(prompt);
		expect(host.session.messages.filter((message) => message.role === "system")).toHaveLength(count);
	});

	it("恢复和分支导航重放各自的指令状态，模型切换使用当前指令", async () => {
		let host = await start();
		await host.session.prompt("first");
		const firstLeaf = host.session.sessionManager.getLeafId();
		if (!firstLeaf) throw new Error("leaf missing");
		await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_BETA");
		await host.session.prompt("second");
		const entries = host.session.sessionManager.getEntries();
		await host.dispose();
		host = await start(SessionManager.inMemory(cwd, entries));
		await host.session.prompt("resume");
		expect(getCurrentSystemPrompt(host.session.messages)).toContain("PROJECT_BETA");
		await host.session.recovery.navigateTree(firstLeaf, { summarize: false });
		await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_ALPHA");
		await host.session.prompt("branch");
		expect(JSON.stringify(server.requests.at(-1))).not.toContain("PROJECT_BETA");
		const model = host.services.modelRuntime.getModel("fixture", "flat");
		if (!model) throw new Error("model missing");
		await host.session.setModel(model);
		await host.session.prompt("switch model");
		expect(JSON.stringify(server.requests.at(-1))).toContain("PROJECT_ALPHA");
		expect(JSON.stringify(server.requests.at(-1))).not.toContain("PROJECT_BETA");
	});
});
