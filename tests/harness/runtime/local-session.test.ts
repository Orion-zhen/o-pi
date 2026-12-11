import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import { getCacheWarmingRequestOptions, normalizeContext } from "@earendil-works/pi-ai";
import { getApiProvider } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "../../../src/harness/session/manager.ts";
import { FileCredentials } from "../../../src/harness/model-services/credentials.ts";
import { defaultModelsPath } from "../../../src/harness/model-services/config.ts";
import { openWorkspaceSession } from "../../../src/harness/runtime/open-session.ts";
import * as workspaceTools from "../../../src/harness/runtime/session/workspace-tools.ts";
import type { WorkspaceSession } from "../../../src/harness/runtime/session/workspace-session.ts";
import { GuiDialogs } from "../../../src/gui/host/session/dialogs.ts";
import { SessionApprovalStore } from "../../../src/harness/approval/rules/store.ts";
import { UsageService } from "../../../src/harness/usage/service.ts";
import { deferred } from "../../helpers/async.ts";
import { GuiTranscript } from "../../../src/gui/host/projection/transcript.ts";
import { GuiPayloads } from "../../../src/gui/host/projection/payloads.ts";
import { startModelServer, type ModelResponse } from "../../cli/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import { expectedRequests, fixtureOS } from "../../fixtures/pi-migration/requests.ts";
import { startApplication } from "../../../src/harness/runtime/application.ts";
import readTool from "../../fixtures/pi-migration/read-tool.json" with { type: "json" };

const temp = useTempDir("opi-native-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_CACHE_RETENTION", "PI_OFFLINE", "PI_SUBAGENT_CHILD");
let server: Awaited<ReturnType<typeof startModelServer>>;
let cwd: string;
let first: ModelResponse;
let authorization: (string | undefined)[];
let session: WorkspaceSession;
let runtime: Awaited<ReturnType<typeof openWorkspaceSession>> | undefined;
async function close() {
	const opened = runtime;
	runtime = undefined;
	await opened?.dispose();
}
async function attach(manager: SessionManager, signal = new AbortController().signal, selectTrust = async () => "仅本次不信任") {
	const ui = new GuiDialogs(() => {}, () => 0, { get: () => "", set() {} }).context();
	runtime = await openWorkspaceSession(manager, { trust: new Map(), selectTrust, remote: undefined, signal,
		event: { type: "session_start", reason: "startup" }, cachedScope: undefined, title: {},
		mcp: { ui, changed() {}, openConfig() {}, openUrl() {} },
		presentation: { ui, approval: { mode: "gui", show: async () => ({ kind: "denied" }) }, store: new SessionApprovalStore(),
			observeSubagent: () => { throw new Error("未预期的子代理调用"); } },
		sessionPresentation: { usageService: new UsageService(), attention() {}, usage() {} }, onModels(_config, error) { if (error) throw new Error(error); },
	});
	session = runtime.session;
	await session.start();
}
const probes = ["probe", "extra"].map(name => ({ name, label: name, description: name, parameters: Type.Object({ value: Type.String() }),
	promptGuidelines: [`Use ${name} only for its declared purpose.`], async execute() { return { content: [{ type: "text" as const, text: "ok" }], details: {} }; } }));

beforeEach(async () => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	process.env.PI_CACHE_RETENTION = "long";
	process.env.PI_OFFLINE = "1";
	delete process.env.PI_SUBAGENT_CHILD;
	cwd = path.join(temp.path, "workspace");
	await mkdir(cwd);
	await mkdir(path.join(process.env.PI_CODING_AGENT_DIR, "configs"), { recursive: true });
	for (const name of ["auto-title", "discord-presence"]) await writeFile(path.join(process.env.PI_CODING_AGENT_DIR, "configs", `${name}.jsonc`), '{"enabled":false}');
	first = { text: "done" };
	authorization = [];
	server = await startModelServer((_, headers) => {
		authorization.push(headers.authorization);
		return server.requests.length === 1 ? first : { text: "done" };
	});
	await writeFile(defaultModelsPath(), JSON.stringify({ providers: { fixture: { api: "openai-completions", apiKey: "fixture", baseUrl: server.url,
		models: ["patch", "flat"].map(id => ({ id, maxTokens: 4096, compat: { supportsMidConvoSystemMessages: id === "patch", supportsMidConvoToolAdditions: id === "patch" } })) } } }));
});
afterEach(async () => { try { await close(); } finally { await server.close(); vi.restoreAllMocks(); vi.useRealTimers(); } });

async function open(manager: SessionManager, model: string) {
	await writeFile(path.join(temp.path, "agent/settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: model,
		defaultThinkingLevel: "off", defaultTools: ["probe"], compaction: { enabled: false } }));
	await attach(manager);
}

it.each(["patch", "flat"])("%s 原生请求与固定的五次 HTTP 请求一致", async id => {
	vi.setSystemTime(new Date(2026, 0, 2, 12));
	const manager = await startApplication({ cwd }, new AbortController().signal, manager => manager);
	first = { tool: "probe", args: { value: "sample" } };
	// 只有阶段 1 的固定请求需要这两个探针。会话、工具选择和执行均使用正式路径。
	const bind = workspaceTools.bindWorkspaceExecution;
	vi.spyOn(workspaceTools, "bindWorkspaceExecution").mockImplementation((...args) => {
		const tools = bind(...args);
		for (const definition of probes) tools.catalog.set(definition.name, { definition, executor: definition,
			sourceInfo: { path: "fixture", source: "inline", scope: "temporary", origin: "top-level" } });
		return tools;
	});
	await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_ALPHA");
	await open(manager, id);
	expect(await session.readSystemPrompt()).toContain("PROJECT_ALPHA");
	await session.prompt("probe now");
	await session.prompt("unchanged");
	await writeFile(path.join(cwd, "AGENTS.md"), "PROJECT_BETA");
	expect(await session.readSystemPrompt()).toContain("PROJECT_ALPHA");
	session.selection.set("extra", true);
	await session.prompt("changed");
	const file = manager.getSessionFile();
	if (!file) throw new Error("缺少会话文件");
	const prefix = await readFile(file, "utf8");
	await close();
	await startApplication({ sessionFile: file }, new AbortController().signal, manager => open(manager, id === "patch" ? "flat" : "patch"));
	await session.prompt("resumed");
	expect((await readFile(file, "utf8")).startsWith(prefix)).toBe(true);
	expect(server.requests).toEqual(expectedRequests(id, manager.getSessionId(), cwd.replaceAll("\\", "/"), fixtureOS()));
});

it("原生会话从 auth.json 解析用户密钥，并在下一轮读取轮换后的凭据", async () => {
	const store = path.join(temp.path, "agent/auth.json");
	await writeFile(store, JSON.stringify({ fixture: { type: "api_key", key: "${TOKEN}", env: { TOKEN: "stored" } } }));
	await open(SessionManager.create(cwd), "patch");
	await session.prompt("first");
	await writeFile(store, JSON.stringify({ fixture: { type: "api_key", key: "rotated" } }));
	await session.prompt("next");
	expect(authorization).toEqual(["Bearer stored", "Bearer rotated"]);
});

it("选择初始模型等待凭据轮换时取消启动，不等待持锁会话结束", async () => {
	const held = deferred<void>(), release = deferred<void>(), reading = deferred<void>();
	const update = new FileCredentials().modify("fixture", async () => {
		held.resolve(); await release.promise;
		return { type: "api_key", key: "rotated" };
	});
	await held.promise;
	const original = FileCredentials.prototype.read;
	const observe = vi.spyOn(FileCredentials.prototype, "read").mockImplementation(function (this: FileCredentials, provider, options) {
		const result = original.call(this, provider, options);
		reading.resolve();
		return result;
	});
	try {
		await writeFile(path.join(temp.path, "agent/settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "patch" }));
		const controller = new AbortController();
		const opening = attach(SessionManager.create(cwd), controller.signal);
		await Promise.race([reading.promise, opening.then(() => { throw new Error("启动未等候凭据"); })]);
		controller.abort();
		await expect(opening).rejects.toMatchObject({ name: "AbortError" });
		expect(server.requests).toEqual([]);
	} finally { observe.mockRestore(); release.resolve(); await update; }
});

it("旧分支保留原始历史，裁剪后调用真实 read 并原地恢复", async () => {
	const file = path.join(temp.path, "old.jsonl");
	await copyFile(new URL("../../fixtures/pi-migration/tree.jsonl", import.meta.url), file);
	const original = await readFile(file, "utf8");
	const manager = SessionManager.open(file, undefined, cwd);
	manager.branch("edited");
	await writeFile(path.join(cwd, "input.txt"), "NATIVE_READ\n");
	first = { tool: "read", args: { path: "input.txt" } };
	await open(manager, "flat");
	session.loadout.setActiveToolsByName(["read"]);
	const transcript = new GuiTranscript(manager, new GuiPayloads());
	const streams: ReturnType<GuiTranscript["streamEvent"]>[] = [];
	const calls: string[] = [];
	const unsubscribe = session.agent.subscribe(event => {
		const appendOnly = transcript.accept(event);
		if (appendOnly !== undefined) streams.push(transcript.streamEvent(appendOnly));
		if (event.type === "tool_execution_start") calls.push(...transcript.snapshot().liveTools.map(tool => tool.toolCallId));
	});
	try { await session.prompt("continue"); } finally { unsubscribe(); }
	expect(calls).toEqual(["call-1"]);
	expect(streams.map(event => event.value)).toContainEqual(expect.objectContaining({ role: "assistant", content: [expect.objectContaining({ type: "toolCall", name: "read", id: "call-1" })] }));
	expect(streams.at(-1)).toMatchObject({ sessionId: manager.getSessionId(), value: { content: [{ type: "text", text: "done" }] } });
	expect(transcript.snapshot()).toMatchObject({ liveTools: [], streamingMessage: null });
	expect(server.requests[0]?.model).toBe("patch");
	expect(JSON.stringify(server.requests)).toContain("EDITED_QUESTION");
	for (const removed of ["RAW_QUESTION", "SCRIPT_OUTPUT", "KEPT_QUESTION"]) expect(JSON.stringify(server.requests)).not.toContain(removed);
	expect(server.requests[0]?.tools).toEqual([readTool]);
	expect(server.requests[1]?.messages.findLast(m => m.role === "tool")).toMatchObject({ tool_call_id: "call-1", content: expect.stringContaining("NATIVE_READ") });
	await close();
	expect((await readFile(file, "utf8")).startsWith(original)).toBe(true);
	const reopened = SessionManager.open(file, undefined, cwd);
	expect(reopened.getBranch().map(e => e.id)).toContain("edited");
	expect(reopened.getBranch().map(e => e.id)).not.toContain("notice");
	const history = new GuiTranscript(reopened, new GuiPayloads()).snapshot();
	expect(JSON.stringify(history.entries.find(e => e.id === "result"))).toContain("SCRIPT_OUTPUT");
	expect(JSON.stringify(history.entries.find(e => e.id === "question"))).toContain("RAW_QUESTION");
	await open(reopened, "flat");
	await session.prompt("resumed");
	expect(JSON.stringify(server.requests.at(-1))).not.toContain("SCRIPT_OUTPUT");
});


it.each(["发送", "取回后取消"])("真实 read 执行期间排队，%s时队列与 HTTP 请求一致", async operation => {
	const manager = SessionManager.create(cwd);
	await open(manager, "patch");
	session.loadout.setActiveToolsByName(["read"]);
	await writeFile(path.join(cwd, "queue.txt"), "QUEUE_TOOL_RESULT");
	first = { tool: "read", args: { path: "queue.txt" } };
	const entered = deferred<void>(), release = deferred<void>();
	session.agent.subscribe(async event => {
		if (event.type === "tool_execution_start") { entered.resolve(); await release.promise; }
	});
	const pending = session.prompt("initial");
	try {
		await entered.promise;
		await session.prompt("later", { streamingBehavior: "followUp" });
		await session.prompt("now", { streamingBehavior: "steer" });
		expect({ steering: session.input.getSteeringMessages(), followUp: session.input.getFollowUpMessages() }).toEqual({ steering: ["now"], followUp: ["later"] });
		expect(server.requests).toHaveLength(1);
		if (operation === "取回后取消") {
			expect(session.input.clearQueue()).toEqual({ steering: ["now"], followUp: ["later"] });
			const stopped = session.abort();
			release.resolve();
			await stopped;
		}
	} finally { release.resolve(); await pending; }
	expect({ steering: session.input.getSteeringMessages(), followUp: session.input.getFollowUpMessages() }).toEqual({ steering: [], followUp: [] });
	const users = server.requests.map(r => r.messages.filter(m => m.role === "user").map(m => m.content));
	const expected = operation === "发送" ? [["initial"], ["initial", "now"], ["initial", "now", "later"]] : [["initial"]];
	expect(users).toEqual(expected.map(turn => turn.map(text => [{ type: "text", text }])));
	const file = manager.getSessionFile();
	if (!file) throw new Error("缺少会话文件");
	await close();
	const stored = SessionManager.open(file).getBranch().flatMap(e => e.type === "message" && e.message.role === "user" ? [e.message.content] : []);
	expect(stored).toEqual(users.at(-1));
});

it.each([
	{ api: "openai-completions", field: "max_completion_tokens", maxTokens: undefined },
	{ api: "openai-completions", field: "max_tokens", maxTokens: 4096 },
	{ api: "openai-responses", field: "max_output_tokens", maxTokens: undefined },
] as const)("$api 保温预算跟随适配器的 $field，仅记录用量，关闭后不再请求", async ({ api, field, maxTokens }) => {
	const manager = SessionManager.create(cwd);
	await writeFile(defaultModelsPath(), JSON.stringify({ providers: { fixture: { api, apiKey: "fixture", baseUrl: server.url,
		extraBody: { [field]: 800 }, models: [{ id: "patch", maxTokens, samplingParams: { [field]: 400 },
			compat: field === "max_tokens" ? { maxTokensField: field } : {}, promptCache: { long: 11 }, cost: { input: 5, cacheWrite: 5, cacheRead: 0.1, output: 5 } }] } } }));
	first = { text: "answer", usage: { prompt_tokens: 1000000, completion_tokens: 1, total_tokens: 1000001 } };
	await open(manager, "patch");
	await session.prompt("warm this prefix");
	await expect.poll(() => manager.getBranch().at(-1)?.type, { timeout: 5000 }).toBe("usage");
	expect(server.requests).toHaveLength(2);
	const [original, warmed] = server.requests;
	if (maxTokens === undefined) expect(original).not.toHaveProperty(field);
	else expect(original).toHaveProperty(field, 800);
	expect(manager.getBranch().filter(e => e.type === "message" && e.message.role === "assistant")).toHaveLength(1);
	expect(manager.getBranch().at(-1)).toMatchObject({ type: "usage", kind: "cache_warm", provider: "fixture" });
	await close();
	await new Promise(resolve => setTimeout(resolve, 1100));
	expect(server.requests).toHaveLength(2);

	// 用同一版本的 pi-ai 直接发送保温请求，预期不复制协议的最小 token 数。
	const protocol = getApiProvider(api);
	if (!protocol) throw new Error(`缺少适配器 ${api}`);
	const { samplingParams, ...model } = session.agent.state.model;
	const options = getCacheWarmingRequestOptions({ apiKey: "fixture" }, new AbortController().signal);
	await protocol.streamSimple(model, normalizeContext({ messages: [] }), options).result();
	const reference = server.requests[2];
	if (!reference) throw new Error("缺少适配器请求");
	expect(reference).toHaveProperty(field, expect.any(Number));
	expect(warmed).toEqual({ ...original, [field]: Reflect.get(reference, field) });
});

it("恢复压缩叶保留空工具选择和摘要，不带入兄弟分支", async () => {
	const file = path.join(temp.path, "compacted.jsonl");
	await copyFile(new URL("../../fixtures/pi-migration/tree.jsonl", import.meta.url), file);
	await open(SessionManager.open(file, undefined, cwd), "patch");
	await session.prompt("resumed");
	expect(server.requests[0]?.model).toBe("flat");
	expect(server.requests[0]?.tools).toBeUndefined();
	const history = JSON.stringify(server.requests[0]?.messages);
	for (const text of ["EARLIER_WORK", "KEPT_QUESTION", "CUSTOM_NOTICE"]) expect(history).toContain(text);
	for (const text of ["EDITED_QUESTION", "RAW_QUESTION", "SCRIPT_OUTPUT"]) expect(history).not.toContain(text);
});

it("取消后等待 agent_end 的订阅者结算再关闭，重开只读到已完成的追加", async () => {
	const manager = SessionManager.create(cwd);
	await open(manager, "patch");
	const ended = deferred<void>(), release = deferred<void>(), streaming = deferred<string>();
	first = { text: "", chunks: ["first", "second", "third"], intervalMs: 100 };
	session.agent.subscribe(async event => {
		if (event.type === "message_update") streaming.resolve(await session.readSystemPrompt());
		if (event.type === "agent_end") { ended.resolve(); await release.promise; }
	});
	const prompt = session.prompt("cancel");
	expect(await streaming.promise).toContain("Workspace:");
	let closed = false;
	const closing = close().then(() => { closed = true; });
	try { await ended.promise; expect(closed).toBe(false); } finally { release.resolve(); }
	await Promise.all([closing, prompt]);
	const file = manager.getSessionFile();
	if (!file) throw new Error("缺少会话文件");
	expect(SessionManager.open(file).getBranch().at(-1)).toMatchObject({ type: "message", message: { role: "assistant", stopReason: "aborted" } });
});

it.each([true, false])("信任=%s 时按作用域读取指令和技能，项目设置不能给自身授予信任", async trusted => {
	const agentDir = path.join(temp.path, "agent");
	const project = path.join(cwd, ".pi");
	await mkdir(path.join(agentDir, "skills", "personal"), { recursive: true });
	await mkdir(path.join(project, "skills", "workspace"), { recursive: true });
	await mkdir(path.join(agentDir, "agents"));
	await writeFile(path.join(agentDir, "skills/personal/SKILL.md"), "---\nname: personal\ndescription: PERSONAL_SKILL\n---\nbody");
	await writeFile(path.join(project, "skills/workspace/SKILL.md"), "---\nname: workspace\ndescription: WORKSPACE_SKILL\n---\nbody");
	await writeFile(path.join(agentDir, "agents/helper.md"), "---\nname: helper\ndescription: PERSONAL_AGENT\ntools: read\n---\nbody");
	await writeFile(path.join(agentDir, "SYSTEM.md"), "PERSONAL_ROLE");
	await writeFile(path.join(project, "SYSTEM.md"), "WORKSPACE_ROLE");
	await writeFile(path.join(agentDir, "APPEND_SYSTEM.md"), "PERSONAL_APPEND");
	await writeFile(path.join(project, "APPEND_SYSTEM.md"), "WORKSPACE_APPEND");
	await writeFile(path.join(cwd, "AGENTS.md"), "WORKSPACE_INSTRUCTION");
	await writeFile(path.join(project, "settings.json"), '{"defaultProjectTrust":"always","defaultModel":"flat"}');
	await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "patch", defaultTools: ["skill", "subagent"] }));
	const signal = new AbortController().signal;
	const ask = vi.fn(async () => trusted ? "仅本次信任" : "仅本次不信任");
	await startApplication({ cwd }, signal, manager => attach(manager, signal, ask));
	const preview = await session.readSystemPrompt();
	await session.prompt("check resource scope");
	expect(ask).toHaveBeenCalledOnce();
	expect(server.requests[0]?.model).toBe(trusted ? "flat" : "patch");
	expect(server.requests[0]?.messages[0]?.content).toBe(preview);
	for (const text of ["PERSONAL_SKILL", "PERSONAL_AGENT", "WORKSPACE_INSTRUCTION", trusted ? "WORKSPACE_ROLE" : "PERSONAL_ROLE", trusted ? "WORKSPACE_APPEND" : "PERSONAL_APPEND"]) expect(preview).toContain(text);
	expect(preview.includes("WORKSPACE_SKILL")).toBe(trusted);
	expect(preview).not.toContain(trusted ? "PERSONAL_ROLE" : "WORKSPACE_ROLE");
	expect(preview).not.toContain(trusted ? "PERSONAL_APPEND" : "WORKSPACE_APPEND");
});
