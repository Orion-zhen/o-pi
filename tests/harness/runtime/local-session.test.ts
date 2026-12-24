import { writeConfigs } from "../../helpers/configs.ts";
import { openTestSession, type TestSession } from "../../helpers/session.ts";
import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getCacheWarmingRequestOptions, normalizeContext } from "@earendil-works/pi-ai";
import { getApiProvider } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { FileCredentials } from "../../../src/harness/models/auth/credentials.ts";
import { defaultModelsPath } from "../../../src/harness/models/config/loader.ts";
import type { WorkspaceSession } from "../../../src/harness/session/workspace-session.ts";
import { startModelServer, type ModelResponse } from "../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-native-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_CACHE_RETENTION", "PI_OFFLINE", "PI_SUBAGENT_CHILD");
let server: Awaited<ReturnType<typeof startModelServer>>;
let cwd: string;
let first: ModelResponse | Promise<ModelResponse>;
let authorization: (string | undefined)[];
let session: WorkspaceSession;
let runtime: TestSession | undefined;
async function close() {
	const opened = runtime;
	runtime = undefined;
	await opened?.dispose();
}
async function attach(manager: SessionManager, signal = new AbortController().signal, selectTrust = async () => "仅本次不信任") {
	runtime = await openTestSession(manager, { signal, select: selectTrust });
	session = runtime.session;
}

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
		const reply = first;
		first = { text: "done" };
		return reply;
	});
	await writeFile(defaultModelsPath(), JSON.stringify({ providers: { fixture: { api: "openai-completions", apiKey: "fixture", baseUrl: server.url,
		models: ["patch", "flat"].map(id => ({ id, maxTokens: 4096, compat: { supportsMidConvoSystemMessages: id === "patch", supportsMidConvoToolAdditions: id === "patch" } })) } } }));
});
afterEach(async () => { try { await close(); } finally { await server.close(); } });

async function open(manager: SessionManager, cacheWarming?: "idle") {
	await writeConfigs(path.join(temp.path, "agent"), {
		model: { default_provider: "fixture", default_model: "patch", default_thinking_level: "off" },
		tools: { default_tools: [] },
		session: { compaction: { enabled: false }, cache_warming: cacheWarming },
	});
	await attach(manager);
}

it("恢复时只为没有思考记录的分支应用默认等级，保留明确选择的 off", async () => {
	await writeFile(defaultModelsPath(), JSON.stringify({ providers: { fixture: {
		api: "openai-completions", apiKey: "fixture", baseUrl: server.url, models: [{ id: "patch", reasoning: true }],
	} } }));
	await writeConfigs(path.join(temp.path, "agent"), { model: { default_thinking_level: "high" } });
	for (const saved of [undefined, "off"] as const) {
		const history = SessionManager.create(cwd);
		history.appendModelChange("fixture", "patch");
		if (saved) history.appendThinkingLevelChange(saved);
		history.appendMessage({ role: "user", content: "继续", timestamp: 1 });
		await attach(SessionManager.open(history.getSessionFile()));
		expect(session.thinkingLevel).toBe(saved ?? "high");
		expect(session.sessionManager.getBranch().filter(entry => entry.type === "thinking_level_change")).toHaveLength(1);
		await close();
	}
});

it("外部配置中单个服务损坏时仍可打开历史，用其他有效服务继续对话", async () => {
	const history = SessionManager.create(cwd);
	history.appendModelChange("broken", "m");
	history.appendMessage({ role: "user", content: "原消息", timestamp: 1 });
	await writeFile(defaultModelsPath(), JSON.stringify({ providers: {
		broken: { oauth: "radius", apiKey: "secret-value" }, malformed: null,
		fixture: { api: "openai-completions", apiKey: "fixture", baseUrl: server.url, models: [{ id: "patch" }] },
	} }));
	await open(SessionManager.open(history.getSessionFile()));
	expect(session.model).toMatchObject({ provider: "fixture", id: "patch" });
	expect(session.modelRuntime.getError()).toMatch(/broken.*baseUrl/);
	expect(session.modelRuntime.getError()).toContain("malformed");
	expect(session.modelRuntime.getError()).not.toContain("secret-value");
	await session.prompt("继续", "followUp");
	expect(JSON.stringify(server.requests[0]?.messages)).toContain("原消息");
});

it("原生会话从 auth.json 解析用户密钥，并在下一轮读取轮换后的凭据", async () => {
	const store = path.join(temp.path, "agent/auth.json");
	await writeFile(store, JSON.stringify({ fixture: { type: "api_key", key: "${TOKEN}", env: { TOKEN: "stored" } } }));
	await open(SessionManager.create(cwd));
	await session.prompt("first", "followUp");
	await writeFile(store, JSON.stringify({ fixture: { type: "api_key", key: "rotated" } }));
	await session.prompt("next", "followUp");
	expect(authorization).toEqual(["Bearer stored", "Bearer rotated"]);
});

it("选择初始模型等待凭据轮换时取消启动，不等待持锁会话结束", async () => {
	const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), reading = Promise.withResolvers<void>();
	const update = new FileCredentials(path.join(temp.path, "agent/auth.json")).modify("fixture", async () => {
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
		await writeConfigs(path.join(temp.path, "agent"), { model: { default_provider: "fixture", default_model: "patch" } });
		const controller = new AbortController();
		const opening = attach(SessionManager.create(cwd), controller.signal);
		await Promise.race([reading.promise, opening.then(() => { throw new Error("启动未等候凭据"); })]);
		controller.abort();
		await expect(opening).rejects.toMatchObject({ name: "AbortError" });
		expect(server.requests).toEqual([]);
	} finally { observe.mockRestore(); release.resolve(); await update; }
});

it("提交后立即等待空闲，会等到输入处理和 SDK 回复都结束", async () => {
	await open(SessionManager.create(cwd));
	const pending = session.prompt("hello", "followUp");
	await session.waitForIdle();
	expect(session.isIdle).toBe(true);
	expect(session.getLastAssistantText()).toBe("done");
	await pending;
});

it("首条消息与排队的 follow-up 同文时，直到实际投递才从队列移除", async () => {
	await open(SessionManager.create(cwd));
	const queues: (readonly string[])[] = [];
	session.agent.subscribe(async event => {
		if (event.type === "turn_start" && !queues.length) {
			await session.prompt("same", "followUp");
		}
		if (event.type === "message_start" && event.message.role === "user") {
			queues.push(session.input.queue.followUp.map(item => item.text));
		}
	});
	await session.prompt("same", "followUp");
	expect(queues).toEqual([["same"], []]);
	expect(server.requests.map(r => r.messages.filter(m => m.role === "user").length)).toEqual([1, 2]);
});

it.each(["发送", "取回后取消"])("真实 read 执行期间排队，%s时队列与 HTTP 请求一致", async operation => {
	const manager = SessionManager.create(cwd);
	await open(manager);
	session.loadout.setActiveToolsByName(["read"]);
	await writeFile(path.join(cwd, "queue.txt"), "QUEUE_TOOL_RESULT");
	first = { tool: "read", args: { path: "queue.txt" } };
	const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	session.agent.subscribe(async event => {
		if (event.type === "tool_execution_start") { entered.resolve(); await release.promise; }
	});
	const pending = session.prompt("initial", "followUp");
	try {
		await entered.promise;
		await session.prompt("later", "followUp");
		await session.prompt("now", "steer");
		const queued = session.input.queue;
		expect(queued).toMatchObject({ steering: [{ text: "now" }], followUp: [{ text: "later" }] });
		expect(server.requests).toHaveLength(1);
		if (operation === "取回后取消") {
			expect(session.input.clearQueue()).toEqual([
				{ text: "now", images: [] }, { text: "later", images: [] },
			]);
			const stopped = session.abort();
			release.resolve();
			await stopped;
		}
	} finally { release.resolve(); await pending; }
	expect(session.input.queue).toEqual({ steering: [], followUp: [] });
	const users = server.requests.map(r => r.messages.filter(m => m.role === "user").map(m => m.content));
	const expected = operation === "发送" ? [["initial"], ["initial", "now"], ["initial", "now", "later"]] : [["initial"]];
	expect(users).toEqual(expected.map(turn => turn.map(text => [{ type: "text", text }])));
	const file = manager.getSessionFile();
	await close();
	const stored = SessionManager.open(file).getBranch().flatMap(e => e.type === "message" && e.message.role === "user" ? [e.message.content] : []);
	expect(stored).toEqual(users.at(-1));
});

async function openWarmSession(api = "openai-completions", field = "max_completion_tokens", maxTokens?: number) {
	const manager = SessionManager.create(cwd);
	await writeFile(defaultModelsPath(), JSON.stringify({ providers: { fixture: { api, apiKey: "fixture", baseUrl: server.url,
		extraBody: { [field]: 800 }, models: [{ id: "patch", maxTokens, samplingParams: { [field]: 400 },
			compat: field === "max_tokens" ? { maxTokensField: field } : {}, promptCache: { long: 11 }, cost: { input: 5, cacheWrite: 5, cacheRead: 0.1, output: 5 } }] } } }));
	first = { text: "answer", usage: { prompt_tokens: 1000000, completion_tokens: 1, total_tokens: 1000001 } };
	await open(manager, "idle");
	await session.prompt("warm this prefix", "followUp");
	return manager;
}

it("同名模型重载后停止旧会话请求的保温", async ({ signal }) => {
	await openWarmSession();
	expect(session.cacheWarmingStatus.state).toBe("scheduled");
	await session.modelRuntime.reload(signal);
	expect(session.cacheWarmingStatus.state).toBe("inactive");
});

it("后台保温请求失败不记用量，下一次保温仍能成功", async () => {
	const manager = await openWarmSession();
	first = { disconnect: true };
	await expect.poll(() => [server.requests.length, session.cacheWarmingStatus.state], { timeout: 5000 }).toEqual([2, "scheduled"]);
	expect(manager.getBranch().at(-1)?.type).toBe("message");
	await expect.poll(() => manager.getBranch().at(-1)?.type, { timeout: 5000 }).toBe("usage");
	expect(server.requests).toHaveLength(3);
	expect(manager.getBranch().filter(entry => entry.type === "usage")).toHaveLength(1);
	expect(session.cacheWarmingStatus.state).toBe("scheduled");
});

it("保温用量写入失败时通知停用，不发布用量，恢复文件后主对话可继续", async () => {
	const manager = await openWarmSession();
	const file = manager.getSessionFile();
	const backup = `${file}.bak`;
	let status: string | undefined;
	const entries: string[] = [];
	session.subscribe(event => {
		if (event.type === "cache_warming_changed") status = session.cacheWarmingStatus.state;
		if (event.type === "entry_appended") entries.push(event.entry.type);
	});
	await rename(file, backup);
	await mkdir(file);
	try {
		await expect.poll(() => status, { timeout: 5000 }).toBe("inactive");
		expect(session.cacheWarmingStatus.reason).toMatch(/usage.*failed/);
		expect(entries).not.toContain("usage");
		expect(manager.getBranch().at(-1)?.type).toBe("message");
	} finally {
		await rmdir(file);
		await rename(backup, file);
	}
	await session.prompt("继续", "followUp");
	expect(session.getLastAssistantText()).toBe("done");
	expect(server.requests).toHaveLength(3);
});

it("保温用量已写入后通知异常可诊断，不误报写入失败", async () => {
	const manager = await openWarmSession();
	const failure = new Error("usage listener failed");
	const report = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		session.subscribe(event => {
			if (event.type === "entry_appended" && event.entry.type === "usage") throw failure;
		});
		await expect.poll(() => manager.getBranch().at(-1)?.type, { timeout: 5000 }).toBe("usage");
		expect(report).toHaveBeenCalledWith(expect.stringMatching(/cache warming/i), failure);
		expect(session.cacheWarmingStatus.reason).not.toMatch(/usage.*failed/);
	} finally { report.mockRestore(); }
});

it.each([
	{ api: "openai-completions", field: "max_completion_tokens", maxTokens: undefined },
	{ api: "openai-completions", field: "max_tokens", maxTokens: 4096 },
	{ api: "openai-responses", field: "max_output_tokens", maxTokens: undefined },
] as const)("$api 保温预算跟随适配器的 $field，仅记录用量，关闭后不再请求", async ({ api, field, maxTokens }) => {
	const manager = await openWarmSession(api, field, maxTokens);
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

it("等待 MCP 工具时暂停，重开后才发出首个请求且只投递一次原消息", async () => {
	const marker = path.join(cwd, "ready");
	await writeFile(path.join(temp.path, "agent/mcp.json"), JSON.stringify({ mcpServers: {
		probe: { command: process.execPath, args: [path.resolve("tests/helpers/slow-mcp.mjs"), marker], exposure: "direct" },
	} }));
	const manager = SessionManager.create(cwd);
	await open(manager);
	const task = session.prompt("原任务", "followUp");
	try {
		await expect.poll(() => session.isStreaming).toBe(true);
		session.pause();
	} finally { await writeFile(marker, ""); await task; }
	expect(server.requests).toHaveLength(0);
	await close();
	await attach(SessionManager.open(manager.getSessionFile()));
	await session.resume();
	expect(server.requests).toHaveLength(1);
	expect(server.requests[0]?.messages.filter(m => m.role === "user")).toMatchObject([{ content: [{ text: "原任务" }] }]);
	expect(server.requests[0]?.messages[0]?.role).toBe("system");
	expect(server.requests[0]?.tools?.some(tool => tool.function.name.includes("host_marker"))).toBe(true);
});

it("继续时首个请求使用暂停期间切换的工具及对应指令", async () => {
	await open(SessionManager.create(cwd));
	session.loadout.setActiveToolsByName(["read"]);
	first = { tool: "read", args: { path: "source" } };
	const unsubscribe = session.subscribe(event => { if (event.type === "tool_execution_end") session.pause(); });
	await session.prompt("原任务", "followUp");
	unsubscribe();
	session.selection.set("codemode", true);
	await session.resume();
	const messages = server.requests[1]?.messages;
	expect(JSON.stringify(messages)).toContain("<codemode>");
	expect(messages?.find(message => "tools" in message)).toMatchObject({ role: "system", tools: [{ function: { name: "codemode" } }] });
});

it("生成最终回答时暂停，等回答完成后不再提供继续", async () => {
	await open(SessionManager.create(cwd));
	first = { text: "", chunks: ["第一段", "第二段"], intervalMs: 80 };
	session.subscribe(event => { if (event.type === "message_update") session.pause(); });
	await session.prompt("原任务", "followUp");
	expect(session.getLastAssistantText()).toBe("第一段第二段");
	expect(session.canResume).toBe(false);
	expect(server.requests).toHaveLength(1);
});

it.each(["继续", "改发消息"])("生成工具调用时暂停，重开后%s不重复提交原任务", async action => {
	const manager = SessionManager.create(cwd);
	await open(manager);
	session.loadout.setActiveToolsByName(["read"]);
	first = { tool: "read", args: { path: "source" }, thinking: "准备读取" };
	session.subscribe(event => { if (event.type === "message_update") session.pause(); });
	await session.prompt("原任务", "followUp");
	expect(server.requests).toHaveLength(1);
	await close();
	await writeFile(path.join(cwd, "source"), "updated-while-paused");
	await attach(SessionManager.open(manager.getSessionFile()));
	expect(session.canResume).toBe(true);
	if (action === "继续") await session.resume();
	else await session.prompt("新任务", "followUp");
	expect(session.canResume).toBe(false);
	expect(server.requests).toHaveLength(2);
	const messages = server.requests[1]?.messages ?? [];
	expect(messages.filter(m => m.role === "user")).toHaveLength(action === "继续" ? 1 : 2);
	if (action === "继续") expect(messages.at(-1)?.content).toContain("updated-while-paused");
	else expect(messages.at(-1)?.role).toBe("user");
	expect(session.getLastAssistantText()).toBe("done");
});

it("继续时保留用户在模型请求期间执行的 Bash 输出", async ({ signal }) => {
	await writeFile(path.join(cwd, "source"), "file-content");
	await open(SessionManager.create(cwd));
	session.loadout.setActiveToolsByName(["read"]);
	const release = Promise.withResolvers<ModelResponse>();
	first = release.promise;
	const running = session.prompt("原任务", "followUp");
	try {
		await expect.poll(() => server.requests.length).toBe(1);
		await session.bash.executeBash("echo shell-note", false, signal);
		session.pause();
	} finally {
		release.resolve({ tool: "read", args: { path: "source" } });
		await running;
	}
	await session.resume();
	const messages = JSON.stringify(server.requests[1]?.messages);
	expect(messages).toContain("shell-note");
	expect(messages).toContain("file-content");
});

it("本批工具全部执行后暂停，重开只继续模型推理", async () => {
	const manager = SessionManager.create(cwd);
	await open(manager);
	session.loadout.setActiveToolsByName(["read"]);
	const file = path.join(cwd, "source");
	await writeFile(file, "first-read");
	first = { tool: "read", args: { path: "source" } };
	session.subscribe(event => { if (event.type === "tool_execution_end") session.pause(); });
	await session.prompt("读取文件", "followUp");
	await close();
	await writeFile(file, "second-read");
	await attach(SessionManager.open(manager.getSessionFile()));
	await session.resume();
	expect(server.requests).toHaveLength(2);
	expect(server.requests[1]?.messages.at(-1)?.content).toContain("first-read");
	expect(session.canResume).toBe(false);
});

it.each([false, true])("重开后继续 edit 沿用暂停前读取的文件版本，文件变更：%s", async changed => {
	await writeFile(path.join(temp.path, "agent/configs/approval-gate.jsonc"), '{"enabled":false}');
	const file = path.join(cwd, "source");
	await writeFile(file, "original text");
	const manager = SessionManager.create(cwd);
	await open(manager);
	session.loadout.setActiveToolsByName(["read", "edit"]);
	first = { tool: "read", args: { path: "source" } };
	await session.prompt("先读", "followUp");
	first = { tool: "edit", args: { path: "source", edits: [{ old: "original", new: "changed" }] } };
	session.subscribe(event => { if (event.type === "message_update") session.pause(); });
	await session.prompt("再改", "followUp");
	await close();
	if (changed) await writeFile(file, "original text with external changes");
	await attach(SessionManager.open(manager.getSessionFile()));
	session.loadout.setActiveToolsByName(["read", "edit"]);
	await session.resume();
	expect(await readFile(file, "utf8")).toBe(changed ? "original text with external changes" : "changed text");
	if (changed) expect(server.requests.at(-1)?.messages.at(-1)?.content).toContain("file changed");
});

it("取消后等待 agent_end 的订阅者结算再关闭，重开只读到已完成的追加", async () => {
	const manager = SessionManager.create(cwd);
	await open(manager);
	const ended = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), streaming = Promise.withResolvers<string>();
	first = { text: "", chunks: ["first", "second", "third"], intervalMs: 100 };
	session.agent.subscribe(async event => {
		if (event.type === "message_update") streaming.resolve(await session.readSystemPrompt());
		if (event.type === "agent_end") { ended.resolve(); await release.promise; }
	});
	const prompt = session.prompt("cancel", "followUp");
	expect(await streaming.promise).toContain("Workspace:");
	let closed = false;
	const closing = close().then(() => { closed = true; });
	try { await ended.promise; expect(closed).toBe(false); } finally { release.resolve(); }
	await Promise.all([closing, prompt]);
	const file = manager.getSessionFile();
	expect(SessionManager.open(file).getBranch().at(-1)).toMatchObject({ type: "message", message: { role: "assistant", stopReason: "aborted" } });
});

it.each([true, false])("信任=%s 时按作用域读取指令和技能，项目设置不能给自身授予信任", async trusted => {
	const agentDir = path.join(temp.path, "agent");
	const project = path.join(cwd, ".pi");
	await mkdir(path.join(agentDir, "skills", "personal"), { recursive: true });
	await mkdir(path.join(project, "skills", "workspace"), { recursive: true });
	await mkdir(path.join(agentDir, "agents"));
	await writeFile(path.join(agentDir, "skills/manual.md"), "---\nname: manual\ndescription: MANUAL_ONLY\ndisable-model-invocation: true\n---\nbody");
	await writeFile(path.join(agentDir, "skills/workspace.md"), "---\nname: workspace\ndescription: USER_FALLBACK\n---\nbody");
	await writeFile(path.join(agentDir, "skills/personal/SKILL.md"), "---\nname: personal\ndescription: PERSONAL_SKILL\n---\nbody");
	await writeFile(path.join(project, "skills/workspace/SKILL.md"), "---\nname: workspace\ndescription: WORKSPACE_SKILL\n---\nbody");
	await writeFile(path.join(agentDir, "agents/helper.md"), "---\nname: helper\ndescription: PERSONAL_AGENT\ntools: read\n---\nbody");
	await writeFile(path.join(agentDir, "SYSTEM.md"), "PERSONAL_ROLE");
	await writeFile(path.join(project, "SYSTEM.md"), "WORKSPACE_ROLE");
	await writeFile(path.join(agentDir, "APPEND_SYSTEM.md"), "PERSONAL_APPEND");
	await writeFile(path.join(project, "APPEND_SYSTEM.md"), "WORKSPACE_APPEND");
	await writeFile(path.join(cwd, "AGENTS.md"), "WORKSPACE_INSTRUCTION");
	await writeConfigs(project, {
		resources: { default_project_trust: "always" },
		model: { default_model: "flat" },
	});
	await writeConfigs(agentDir, {
		model: { default_provider: "fixture", default_model: "patch" },
		tools: { default_tools: ["skill", "subagent"] },
	});
	const signal = new AbortController().signal;
	const ask = vi.fn(async () => trusted ? "仅本次信任" : "仅本次不信任");
	await attach(SessionManager.create(cwd), signal, ask);
	const preview = await session.readSystemPrompt();
	await session.prompt("check resource scope", "followUp");
	expect(ask).toHaveBeenCalledOnce();
	expect(server.requests[0]?.model).toBe(trusted ? "flat" : "patch");
	expect(server.requests[0]?.messages[0]?.content).toBe(preview);
	for (const text of ["PERSONAL_SKILL", "PERSONAL_AGENT", "WORKSPACE_INSTRUCTION", trusted ? "WORKSPACE_ROLE" : "PERSONAL_ROLE", trusted ? "WORKSPACE_APPEND" : "PERSONAL_APPEND"]) expect(preview).toContain(text);
	expect(preview).not.toContain("MANUAL_ONLY");
	expect(preview).toContain(trusted ? "WORKSPACE_SKILL" : "USER_FALLBACK");
	expect(preview).not.toContain(trusted ? "USER_FALLBACK" : "WORKSPACE_SKILL");
	expect(preview).not.toContain(trusted ? "PERSONAL_ROLE" : "WORKSPACE_ROLE");
	expect(preview).not.toContain(trusted ? "PERSONAL_APPEND" : "WORKSPACE_APPEND");
});

it.skipIf(process.platform === "win32")("脚本并发提交的 Bash 按序执行，首条命令失败后仍可读取它写入的文件", async () => {
	await writeFile(path.join(temp.path, "agent/configs/approval-gate.jsonc"), '{"enabled":false}');
	await open(SessionManager.create(cwd));
	session.loadout.setActiveToolsByName(["codemode", "bash"]);
	first = { tool: "codemode", args: { code: `
		const [write, read] = await Promise.all([
			tools.bash({ command: "sleep 0.2; printf ready > result; exit 7" }),
			tools.bash({ command: "cat result" }),
		]);
		text(write.exit_code + ":" + read.output);` } };
	await session.prompt("执行命令并读取结果", "followUp");
	expect(server.requests[1]?.messages.findLast(m => m.role === "tool")?.content).toContain("7:ready");
	expect(session.messages.find(message => message.role === "toolResult")).toMatchObject({
		nestedCalls: { complete: true, calls: [
			{ id: "call-1/1", name: "bash", status: "error" },
			{ id: "call-1/2", name: "bash", status: "ok" },
		] },
	});
});
