import { writeConfigs } from "../../helpers/configs.ts";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import type { HostEvent } from "../../../src/protocol/events.ts";
import { appendPiReplacement } from "../../helpers/session-manager.ts";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { startModelServer } from "../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import { deferred } from "../../helpers/async.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { assistant, call, result } from "../../helpers/transcript-fixtures.ts";
import { dispatchCurrent } from "../current-session.ts";
import { readDialogs, readSnapshot, replayEvents } from "../read-snapshot.ts";

const temp = useTempDir("opi-daily-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let host: AppHost;
let server: Awaited<ReturnType<typeof startModelServer>>;
let agent: string;
let cwd: string;
const provider = "daily";

beforeEach(async () => {
	setTestHome(temp.path);
	agent = join(temp.path, "agent");
	cwd = join(temp.path, "work");
	process.env.PI_CODING_AGENT_DIR = agent;
	process.env.PI_OFFLINE = "1";
	await mkdir(cwd);
	await mkdir(join(agent, "configs"), { recursive: true });
	for (const name of ["auto-title", "discord-presence"]) await writeFile(join(agent, "configs", name + ".jsonc"), '{"enabled":false}');
	await writeConfigs(agent, {
		resources: { default_project_trust: "never" },
		model: { default_provider: provider, default_model: "basic", default_thinking_level: "off", enabled_models: ["daily/*"], retry: { enabled: false } },
		tools: { default_tools: ["read"], extensions: ["-builtin:tool-search"] },
		session: { compaction: { enabled: false, keep_recent_tokens: 6 } },
	});
	server = await startModelServer(request => {
		const last = request.messages.at(-1);
		if (last?.role === "user" && JSON.stringify(last.content).includes("RETRY_QUESTION")) {
			return { tool: "read", args: { path: "retry.txt" } };
		}
		return { text: request.tools ? "ANSWER" : "SUMMARY", usage: { prompt_tokens: 51, completion_tokens: 3, total_tokens: 54 } };
	});
	await writeFile(join(agent, "models.json"), JSON.stringify({ providers: {
		daily: { baseUrl: server.url, apiKey: "test", api: "openai-completions", models: [{ id: "basic" }] },
	} }), { mode: 0o600 });
	host = new AppHost();
});
afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await host.dispose();
	await server.close();
});

async function start(file?: string) {
	const client = host.createClient();
	await host.start(cwd);
	if (file) await client.dispatch({ action: "openSession", path: file }, null);
	return client;
}

it("技能加载失败不发送任务，改用已安装的技能后展开任务模板", async () => {
	const skill = join(agent, "skills", "review");
	await mkdir(skill, { recursive: true });
	await writeFile(join(skill, "SKILL.md"), "---\nname: review\ndescription: 审查代码\n---\n先检查测试覆盖。");
	await mkdir(join(agent, "prompts"));
	await writeFile(join(agent, "prompts", "check.md"), "审查 $1 的改动，重点检查 ${@:2}");
	const client = await start();
	await dispatchCurrent(client, prompt("/skill:missing 检查代码"));
	expect(server.requests).toHaveLength(0);
	await dispatchCurrent(client, prompt('/skill:review\n  /check "src/app shell" 登录 退出'));
	const messages = server.requests.at(-1)?.messages;
	expect(JSON.stringify(messages)).toContain("先检查测试覆盖。");
	expect(messages?.at(-1)?.content).toEqual([{ type: "text", text: "审查 src/app shell 的改动，重点检查 登录 退出" }]);
});

it("重载更新技能补全和冲突来源，隐藏命令仍可手动加载", async () => {
	const settings = join(agent, "configs/resources.jsonc");
	const global = JSON.parse(await readFile(settings, "utf8"));
	await writeFile(settings, JSON.stringify({ ...global, default_project_trust: "always", enable_skill_commands: false }));
	await writeConfigs(agent, { tools: { default_tools: ["skill"] } });
	const project = join(cwd, ".pi");
	for (const [dir, description] of [[agent, "PERSONAL"], [project, "PROJECT"]] as const) {
		await mkdir(join(dir, "skills", "demo"), { recursive: true });
		await writeFile(join(dir, "skills/demo/SKILL.md"), `---\nname: demo\ndescription: ${description}\n---\n${description} BODY`);
	}
	const client = await start();
	const commands = () => readSnapshot(client).commands;
	const notices = () => replayEvents(client).findLast(e => e.type === "notices")?.value.map(item => item.text) ?? [];
	const personal = join(agent, "skills/demo/SKILL.md"), active = join(project, "skills/demo/SKILL.md");
	expect(commands().some(c => c.name === "skill:demo")).toBe(false);
	expect(commands().some(c => c.name === "skill")).toBe(true);
	expect(notices()).toContain(`技能 /skill:demo 同名冲突\n生效　项目 · ${active}\n忽略　个人 · ${personal}`);
	await expect(dispatchCurrent(client, { ...prompt("/skill:demo"), files: [{ name: "test.txt", text: "text" }] })).rejects.toThrow("命令不支持附件");
	await dispatchCurrent(client, prompt("/skill:demo"));
	expect(server.requests).toHaveLength(0);
	expect(readSnapshot(client).messages.at(-1)).toMatchObject({ role: "custom", view: "skill", content: expect.stringContaining("PROJECT BODY") });
	await dispatchCurrent(client, prompt("检查"));
	expect(JSON.stringify(server.requests.at(-1)?.messages)).toContain("demo: PROJECT");
	await writeConfigs(project, { resources: { enable_skill_commands: true } });
	await dispatchCurrent(client, { action: "reload" });
	expect(commands()).toContainEqual({ name: "skill:demo", description: "PROJECT", origin: `项目 · ${active}` });
	expect(notices().filter(text => text.includes("同名冲突"))).toHaveLength(1);
	await writeConfigs(agent, { notices: { resources: false } });
	await dispatchCurrent(client, { action: "reload" });
	expect(notices().join("")).not.toContain("同名冲突");
	await dispatchCurrent(client, prompt("/skill"));
	expect(notices().join("")).toContain("Disclosed skills:");
	await writeConfigs(agent, { notices: {} });
	await rm(active);
	await dispatchCurrent(client, { action: "reload" });
	expect(notices().join("")).not.toContain("同名冲突");
	expect(commands()).toContainEqual({ name: "skill:demo", description: "PERSONAL", origin: `个人 · ${personal}` });
});

it("编辑同一服务的第二个协议，切换、重载、重开后按选定模型请求独立地址", async () => {
	const other = await startModelServer(() => ({ text: "RESPONSE" }));
	try {
		let client = await start();
		const original = (await client.query({ query: "modelServices" }, null)).content;
		const content = JSON.stringify({ providers: { daily: {
			api: "openai-completions", baseUrl: server.url, apiKey: "test", extraBody: { custom_flag: 42, remove: 1 },
			models: [{ id: "basic" }, { id: "custom", baseUrl: other.url, api: "openai-responses", reasoning: true, defaultThinkingLevel: "low" }],
			modelOverrides: { custom: { defaultThinkingLevel: "high", dropParams: ["remove"], maxTokens: 512 } },
		} } });
		await client.dispatch({ action: "saveModelServices", original, content }, null);
		await dispatchCurrent(client, { action: "reload" });
		expect(readSnapshot(client).scopedModels).toEqual(["daily/basic", "daily/custom"]);
		await dispatchCurrent(client, { action: "model", provider, id: "custom" });
		expect(readSnapshot(client)).toMatchObject({ thinking: "high", modelTools: ["read"] });
		await dispatchCurrent(client, { action: "thinking", level: "medium" });
		await dispatchCurrent(client, prompt("first"));
		const file = client.selected?.file;
		if (!file) throw new Error("缺少会话文件");
		await host.dispose();
		host = new AppHost();
		client = await start(file);
		expect(readSnapshot(client)).toMatchObject({ model: { provider, id: "custom" }, thinking: "medium", modelTools: ["read"] });
		await dispatchCurrent(client, prompt("second"));
		expect(server.requests).toHaveLength(0);
		expect(other.requests).toHaveLength(2);
		for (const request of other.requests) {
			expect(request).toMatchObject({ model: "custom", custom_flag: 42, max_output_tokens: 512, input: expect.any(Array) });
			expect(request).not.toHaveProperty("remove");
		}
		expect(readSnapshot(client).messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "RESPONSE" }] });
		await client.dispatch({ action: "saveModelServices", original: content, content: '{"providers":{}}' }, null);
		await dispatchCurrent(client, { action: "reload" });
		expect(readSnapshot(client).models.some(model => model.provider === provider)).toBe(false);
		expect(readSnapshot(client).model?.provider).not.toBe(provider);
	} finally { await other.close(); }
});

it("重开已编辑的溢出回复时按原条目 ID 隐藏失败尝试", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendMessage({ role: "user", content: "ORIGINAL_REQUEST", timestamp: 1 });
	const failed = manager.appendMessage({
		...assistant([{ type: "text", text: "ORIGINAL_FAILURE" }], "error"), provider, model: "basic",
		errorMessage: "Input length exceeds the model's maximum context length of 128000 tokens",
	});
	appendPiReplacement(manager, failed.id, "EDITED_FAILURE");
	const file = manager.getSessionFile();
	const client = await start(file);
	await dispatchCurrent(client, { action: "settings", changes: { "compaction.enabled": true } });
	await dispatchCurrent(client, prompt("CONTINUE"));
	const history = SessionManager.open(file).getBranch();
	expect(history).toContainEqual(failed);
	expect(history).toContainEqual(expect.objectContaining({ type: "context_edit", targetId: failed.id, replacement: null }));
	const request = JSON.stringify(server.requests.at(-1)?.messages);
	expect(request).toContain("ORIGINAL_REQUEST");
	expect(request).toContain("CONTINUE");
	expect(request).not.toContain("ORIGINAL_FAILURE");
	expect(request).not.toContain("EDITED_FAILURE");
});

it("重开被截断的工具调用时，连同 Pi 编辑过的工具结果一起隐藏", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendMessage({ role: "user", content: "READ", timestamp: 1 });
	const failed = manager.appendMessage({ ...assistant([call], "length"), provider, model: "basic" });
	const output = manager.appendMessage(result);
	appendPiReplacement(manager, output.id, "EDITED_RESULT");
	const file = manager.getSessionFile();
	const client = await start(file);
	await dispatchCurrent(client, { action: "settings", changes: { "compaction.enabled": true } });
	await dispatchCurrent(client, prompt("CONTINUE"));
	const history = SessionManager.open(file).getBranch();
	const hidden = history.flatMap(entry => entry.type === "context_edit" && entry.replacement === null ? [entry.targetId] : []);
	expect(hidden).toEqual([failed.id, output.id]);
	const request = JSON.stringify(server.requests.at(-1)?.messages);
	expect(request).toContain("CONTINUE");
	expect(request).not.toContain("EDITED_RESULT");
});

it("压缩保存 system、用量和保留区间，重开只向模型发送摘要和保留的历史", async () => {
	let client = await start();
	await dispatchCurrent(client, prompt("!printf VISIBLE_SHELL"));
	await dispatchCurrent(client, prompt("!!printf HIDDEN_SHELL"));
	await dispatchCurrent(client, prompt("FIRST_TO_SUMMARIZE"));
	const first = JSON.stringify(server.requests.at(-1)?.messages);
	expect(first).toContain("VISIBLE_SHELL");
	expect(first).not.toContain("HIDDEN_SHELL");
	await dispatchCurrent(client, prompt("KEPT_QUESTION_123456789"));
	const file = client.selected?.file;
	if (!file) throw new Error("缺少会话文件");
	const prefix = await readFile(file, "utf8");
	await dispatchCurrent(client, { action: "compact", instructions: "KEEP_FOCUS" });
	const summaryRequest = JSON.stringify(server.requests.at(-1));
	for (const value of ["FIRST_TO_SUMMARIZE", "VISIBLE_SHELL", "KEEP_FOCUS"]) expect(summaryRequest).toContain(value);
	for (const value of ["HIDDEN_SHELL", "KEPT_QUESTION"]) expect(summaryRequest).not.toContain(value);
	await host.dispose();
	expect((await readFile(file, "utf8")).startsWith(prefix)).toBe(true);
	const history = SessionManager.open(file).getBranch();
	const kept = history.findLast(e => e.type === "message" && e.message.role === "user");
	expect(history.at(-1)).toMatchObject({ type: "compaction", summary: "SUMMARY", firstKeptEntryId: kept?.id,
		usage: { totalTokens: 54 }, systemMessage: { role: "system", toolsAdded: [{ name: "read" }] } });
	host = new AppHost();
	client = await start(file);
	expect(readSnapshot(client).context?.tokens).toBeNull();
	await dispatchCurrent(client, prompt("AFTER_COMPACTION"));
	const request = server.requests.at(-1);
	expect(request?.tools?.map(t => t.function.name)).toEqual(["read"]);
	const messages = JSON.stringify(request?.messages);
	for (const value of ["<summary>", "SUMMARY", "KEPT_QUESTION", "AFTER_COMPACTION"]) expect(messages).toContain(value);
	for (const value of ["FIRST_TO_SUMMARIZE", "VISIBLE_SHELL", "HIDDEN_SHELL"]) expect(messages).not.toContain(value);
	expect(readSnapshot(client).context?.tokens).toBe(54);

	if (!kept) throw new Error("缺少保留条目");
	await host.dispose();
	appendPiReplacement(SessionManager.open(file), kept.id, "EDITED_QUESTION");
	host = new AppHost();
	client = await start(file);
	await dispatchCurrent(client, { action: "compact", instructions: "" });
	const update = JSON.stringify(server.requests.at(-1)?.messages);
	expect(update).toContain("<previous-summary>");
	expect(update).toContain("EDITED_QUESTION");
	expect(update).not.toContain("KEPT_QUESTION");
	await dispatchCurrent(client, prompt("AFTER_SECOND"));
	const next = JSON.stringify(server.requests.at(-1)?.messages);
	expect(next.match(/<summary>/g)).toHaveLength(1);
	expect(next).toContain("AFTER_COMPACTION");
	expect(next).not.toContain("EDITED_QUESTION");
});

it("分支摘要预留量耗尽模型窗口时不发送请求，保留原分支", async () => {
	await writeConfigs(agent, { session: { branch_summary: { reserve_tokens: 128000 } } });
	const client = await start();
	await dispatchCurrent(client, prompt("COMMON"));
	const target = readSnapshot(client).leafId;
	if (!target) throw new Error("缺少分支");
	await dispatchCurrent(client, prompt("OTHER_BRANCH"));
	const { leafId } = readSnapshot(client);
	const before = server.requests.length;
	await expect(dispatchCurrent(client, { action: "navigate", entryId: target, summarize: true })).rejects.toThrow("branch_summary.reserve_tokens");
	expect(server.requests).toHaveLength(before);
	expect(readSnapshot(client)).toMatchObject({ leafId, compacting: false });
});

it("分支摘要引用原叶，JSONL 仅导出当前分支", async () => {
	const client = await start();
	const events: HostEvent[] = [];
	client.subscribe(event => events.push(event));
	await dispatchCurrent(client, prompt("COMMON"));
	const session = client.selected?.interactive?.runtime.session;
	if (!session) throw new Error("缺少会话");
	const manager = session.sessionManager;
	const target = manager.getLeafId();
	if (!target) throw new Error("缺少分支");
	await dispatchCurrent(client, prompt("OTHER_BRANCH"));
	const old = manager.getLeafId();
	await dispatchCurrent(client, { action: "navigate", entryId: target, summarize: true });
	expect(manager.getBranch().at(-1)).toMatchObject({ type: "branch_summary", parentId: target, fromId: old, summary: expect.stringContaining("SUMMARY") });
	await dispatchCurrent(client, prompt("CURRENT_BRANCH"));
	const request = JSON.stringify(server.requests.at(-1));
	expect(request).toContain("SUMMARY");
	expect(request).not.toContain("OTHER_BRANCH");
	await dispatchCurrent(client, { action: "export", format: "jsonl" });
	const jsonl = events.findLast(e => e.type === "download")?.content;
	expect(jsonl).toContain("CURRENT_BRANCH");
	expect(jsonl).not.toContain("OTHER_BRANCH");
});

it("关闭宿主时结束凭据输入，不写入未完成的登录", async () => {
	const client = await start();
	const login = dispatchCurrent(client, { action: "login", provider, type: "api_key" });
	await expect.poll(() => readDialogs(client).length).toBe(1);
	await host.dispose();
	await login;
	expect(JSON.parse(await readFile(join(agent, "auth.json"), "utf8"))).not.toHaveProperty(provider);
});

it("llama.cpp 仅通过自定义服务接入，按配置的地址和模型请求", async () => {
	const client = await start();
	expect(client.selected?.interactive?.runtime.session.modelRuntime.collection.getProvider("llama.cpp")).toBeUndefined();
	await writeFile(join(agent, "models.json"), JSON.stringify({ providers: {
		"llama.cpp": { baseUrl: server.url, apiKey: "local", api: "openai-completions", models: [{ id: "local-model" }] },
	} }));
	await dispatchCurrent(client, { action: "reload" });
	await dispatchCurrent(client, { action: "model", provider: "llama.cpp", id: "local-model" });
	await dispatchCurrent(client, prompt("test"));
	expect(server.requests.at(-1)?.model).toBe("local-model");
});

it.each([
	{ defaultModel: "b", favorites: ["daily/a"] },
	{ defaultModel: "missing", favorites: ["daily/b", "daily/a"] },
])("默认模型 $defaultModel 优先，失效时按常用顺序回退，切回模型恢复分支偏好", async ({ defaultModel, favorites }) => {
	await writeConfigs(agent, {
		resources: { default_project_trust: "never" },
		model: { default_provider: provider, default_model: defaultModel, enabled_models: favorites, default_thinking_level: "low" },
	});
	await writeFile(join(agent, "models.json"), JSON.stringify({ providers: {
		daily: { baseUrl: server.url, apiKey: "test", api: "openai-completions", models: [
			{ id: "a", reasoning: true }, { id: "b", reasoning: true, defaultThinkingLevel: "high" },
		] },
	} }));
	const client = await start();
	expect(readSnapshot(client)).toMatchObject({ model: { id: "b" }, thinking: "high", scopedModels: favorites });
	await dispatchCurrent(client, { action: "thinking", level: "medium" });
	await dispatchCurrent(client, { action: "model", provider, id: "a" });
	expect(readSnapshot(client).thinking).toBe("low");
	await dispatchCurrent(client, { action: "model", provider, id: "b" });
	expect(readSnapshot(client).thinking).toBe("medium");
});

async function loginOpenAI(client: ReturnType<AppHost["createClient"]>) {
	const login = dispatchCurrent(client, { action: "login", provider: "openai", type: "api_key" });
	await expect.poll(() => readDialogs(client).length).toBe(1);
	const [dialog] = readDialogs(client);
	if (!dialog) throw new Error("缺少登录输入框");
	await dispatchCurrent(client, { action: "dialog", id: dialog.id, value: "secret" });
	await login;
}

function clearProviderCredentials() {
	for (const key of Object.keys(process.env)) if (/(KEY|TOKEN|CREDENTIALS)$/.test(key)) vi.stubEnv(key, undefined);
}

it("首次登录选中可用模型并刷新通配符，保留原全局默认", async () => {
	clearProviderCredentials();
	await rm(join(agent, "models.json"));
	await writeConfigs(agent, {
		resources: { default_project_trust: "never" },
		model: { default_provider: provider, default_model: "missing", enabled_models: ["openai/*"] },
	});
	const client = await start();
	expect(readSnapshot(client).model).toBeNull();
	await loginOpenAI(client);
	const snapshot = readSnapshot(client);
	expect(snapshot.model?.provider).toBe("openai");
	expect(snapshot.scopedModels).toContain(`openai/${snapshot.model?.id}`);
	expect(snapshot.defaultModel.id).toBe("missing");
	expect(snapshot.modelScopeChanged).toBe(false);
});

it("登录仅联网刷新目标服务，目录失败仍可用静态模型且不替换当前选择", async () => {
	clearProviderCredentials();
	vi.stubEnv("ANTHROPIC_API_KEY", "fixture");
	const client = await start();
	vi.stubEnv("PI_OFFLINE", undefined);
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 403 }));
	await loginOpenAI(client);
	expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/api/models/providers/openai"]);
	expect(readSnapshot(client).models.some(model => model.provider === "openai")).toBe(true);
	expect(readSnapshot(client).model?.provider).toBe(provider);
});

it.each([false, true])("共享目录刷新并更新项目通配符，保留临时选择 %s", async edited => {
	clearProviderCredentials();
	vi.stubEnv("OPENAI_API_KEY", "fixture");
	await writeConfigs(agent, {
		resources: { default_project_trust: "always" },
		model: { default_provider: provider, default_model: "basic" },
	});
	await mkdir(join(cwd, ".pi"));
	await writeConfigs(join(cwd, ".pi"), { model: { enabled_models: ["openai/*"] } });
	const client = await start();
	vi.stubEnv("PI_OFFLINE", undefined);
	const response = deferred<Response>();
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => response.promise);
	const first = dispatchCurrent(client, { action: "refreshModelCatalog" });
	const second = dispatchCurrent(client, { action: "refreshModelCatalog" });
	await expect.poll(() => fetch.mock.calls.length).toBe(1);
	if (edited) await dispatchCurrent(client, { action: "scopeModels", models: ["daily/basic"] });
	const model = client.selected?.interactive?.runtime.session.modelRuntime.getAvailableSnapshot().find(model => model.provider === "openai");
	response.resolve(Response.json([{ ...model, id: "catalog-new" }], { headers: { "last-modified": "Tue, 01 Jan 2030 00:00:00 GMT" } }));
	await Promise.all([first, second]);
	expect(readSnapshot(client).models.some(model => model.id === "catalog-new")).toBe(true);
	if (edited) expect(readSnapshot(client).scopedModels).toEqual(["daily/basic"]);
	else expect(readSnapshot(client).scopedModels).toContain("openai/catalog-new");
	expect(readSnapshot(client).modelScopeChanged).toBe(true);
	await dispatchCurrent(client, { action: "refreshModelCatalog" });
	expect(fetch).toHaveBeenCalledTimes(1);
});

async function startRetry(baseDelaySeconds: number, prepareSummary = false) {
	const file = join(agent, "configs/model.jsonc");
	const settings = JSON.parse(await readFile(file, "utf8"));
	settings.retry = { enabled: true, max_retries: 1, base_delay_seconds: baseDelaySeconds, provider: { max_retries: 0 } };
	await writeFile(file, JSON.stringify(settings));
	const client = await start();
	const session = client.selected?.interactive?.runtime.session;
	if (!session) throw new Error("缺少会话");
	if (prepareSummary) {
		await dispatchCurrent(client, prompt("COMMON"));
		await dispatchCurrent(client, prompt("OTHER_BRANCH"));
	}
	vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: { message: "overloaded" } }, { status: 503 }));
	return { client, session };
}

it.each([false, true])("分支总结追加或替换要求，重试成功后清除进度，替换=%s", async replaceInstructions => {
	const { client, session } = await startRetry(0.03, true);
	const target = session.sessionManager.getBranch().find(e => e.type === "message" && e.message.role === "assistant");
	if (!target) throw new Error("缺少分支");
	const states: unknown[] = [];
	session.subscribe(event => {
		if (event.type.startsWith("summarization_retry_")) states.push(readSnapshot(client).compacting);
	});
	await dispatchCurrent(client, { action: "navigate", entryId: target.id, summarize: true, customInstructions: "重点保留结论", replaceInstructions });
	expect(states).toEqual([
		{ kind: "branchSummary", retry: { attempt: 1, maxAttempts: 1, retryAt: expect.any(Number) } },
		{ kind: "branchSummary", retry: { attempt: 1, maxAttempts: 1, retryAt: null } },
		{ kind: "branchSummary", retry: null },
	]);
	expect(readSnapshot(client).compacting).toBe(false);
	const request = JSON.stringify(server.requests.at(-1)?.messages);
	expect(request).toContain("重点保留结论");
	expect(request.includes("Create a structured summary of this conversation branch")).toBe(!replaceInstructions);
});

it("分支总结退避时可重连和取消，保留原分支", async () => {
	const { client, session } = await startRetry(30, true);
	const old = session.sessionManager.getLeafId();
	const target = session.sessionManager.getBranch().find(e => e.type === "message" && e.message.role === "assistant");
	if (!target) throw new Error("缺少分支");
	const pending = dispatchCurrent(client, { action: "navigate", entryId: target.id, summarize: true });
	try {
		await expect.poll(() => readSnapshot(client).compacting).toMatchObject({ kind: "branchSummary", retry: { attempt: 1 } });
	} finally {
		await dispatchCurrent(client, { action: "abort" });
		await pending;
	}
	expect(readSnapshot(client)).toMatchObject({ compacting: false, leafId: old, running: false });
	expect(server.requests).toHaveLength(2);
});

it("手动压缩耗尽重试次数后清理状态，允许再次压缩", async () => {
	const { client } = await startRetry(0.01, true);
	vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json({ error: { message: "overloaded" } }, { status: 503 }));
	const states: unknown[] = [];
	client.subscribe(event => { if (event.type === "snapshot" && event.value) states.push(event.value.compacting); });
	await expect(dispatchCurrent(client, { action: "compact", instructions: "" })).rejects.toThrow("overloaded");
	expect(states).toContainEqual({ kind: "compaction", retry: { attempt: 1, maxAttempts: 1, retryAt: expect.any(Number) } });
	expect(readSnapshot(client).compacting).toBe(false);
	await dispatchCurrent(client, { action: "compact", instructions: "" });
	expect(readSnapshot(client).compacting).toBe(false);
});

it("服务过载时重试，读取文件后才结束，保留失败记录且不重复发送原问题", async () => {
	await writeFile(join(cwd, "retry.txt"), "RETRY_TOOL_RESULT");
	const { client, session } = await startRetry(0.005);
	await dispatchCurrent(client, prompt("RETRY_QUESTION"));
	expect(readSnapshot(client)).toMatchObject({ running: false, retrying: false });
	const history = session.sessionManager.getBranch();
	const error = history.find(e => e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "error");
	expect(error).toBeDefined();
	expect(history).toContainEqual(expect.objectContaining({ type: "context_edit", targetId: error?.id, replacement: null }));
	expect(server.requests).toHaveLength(2);
	expect(JSON.stringify(server.requests.at(-1)?.messages)).toContain("RETRY_TOOL_RESULT");
	expect(history.filter(e => e.type === "message" && e.message.role === "toolResult")).toHaveLength(1);
	const messages = JSON.stringify(server.requests[0]?.messages);
	expect(messages.match(/RETRY_QUESTION/g)).toHaveLength(1);
	expect(messages).not.toContain("overloaded");
	expect(readSnapshot(client).messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "ANSWER" }] });
});

it("重试请求进行中停止会话，取消在途请求并结束重试", async () => {
	const { client } = await startRetry(0.005);
	const started = Promise.withResolvers<void>();
	vi.mocked(globalThis.fetch).mockImplementationOnce(async (_url, init) => {
		started.resolve();
		return new Promise((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
		});
	});
	const pending = dispatchCurrent(client, prompt("FIRST"));
	await started.promise;
	await dispatchCurrent(client, { action: "abort" });
	await pending;
	expect(readSnapshot(client)).toMatchObject({ running: false, retrying: false });
});

it("在退避开始时停止会话，后续提问不再重发失败的请求", async () => {
	const { client } = await startRetry(30);
	const pending = dispatchCurrent(client, prompt("RETRY_QUESTION"));
	await expect.poll(() => readSnapshot(client).retrying).toBe(true);
	await dispatchCurrent(client, { action: "abort" });
	await pending;
	expect(readSnapshot(client)).toMatchObject({ running: false, retrying: false });
	expect(server.requests).toHaveLength(0);
	await dispatchCurrent(client, prompt("NEXT_QUESTION"));
	expect(server.requests).toHaveLength(1);
	expect(readSnapshot(client).messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "ANSWER" }] });
});

it("用户命令保留非零退出码和完整日志，模型只收到截断的 UTF-8 尾部", async () => {
	const client = await start();
	await writeFile(join(cwd, "long.txt"), "START_OF_LOG" + "界".repeat(30000) + "END_OF_LOG");
	await dispatchCurrent(client, prompt("!cat long.txt; exit 7"));
	const entry = client.selected?.interactive?.runtime.session.sessionManager.getBranch().at(-1);
	if (entry?.type !== "message" || entry.message.role !== "bashExecution") throw new Error("缺少命令记录");
	const message = entry.message;
	if (!message.fullOutputPath) throw new Error("缺少完整输出");
	try {
		expect(message).toMatchObject({ exitCode: 7, cancelled: false, truncated: true });
		expect(message.output).not.toContain("�");
		expect(message.output).not.toContain("START_OF_LOG");
		expect(message.output).toMatch(/界END_OF_LOG$/);
		expect(await readFile(message.fullOutputPath, "utf8")).toBe(await readFile(join(cwd, "long.txt"), "utf8"));
		await dispatchCurrent(client, prompt("check"));
		const messages = JSON.stringify(server.requests.at(-1)?.messages);
		expect(messages).toContain("END_OF_LOG");
		expect(messages).not.toContain("START_OF_LOG");
	} finally { await rm(message.fullOutputPath); }
});
