import { useHostHome, disableBackground, singleDialog, sessionFile, writeModel } from "../fixtures.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { CODEX_SPEED_ENTRY } from "../../../src/harness/models/codex-speed/state.ts";
import { appendPiReplacement } from "../../helpers/session-manager.ts";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { startModelServer } from "../../helpers/model-server.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { assistant, call, result } from "../../helpers/transcript-fixtures.ts";
import { currentSession } from "../current-session.ts";
import { readDialogs, replayEvents } from "../read-snapshot.ts";

const temp = useHostHome("opi-daily-");
let client: ReturnType<AppHost["createClient"]>;
let server: Awaited<ReturnType<typeof startModelServer>>;
let agent: string;
let cwd: string;
const provider = "daily";
const defaultModelConfig = { default_provider: provider, default_model: "basic", default_thinking_level: "off", enabled_models: ["daily/*"] };
const { dispatch, query, snapshot, send, reload } = currentSession(() => client);
const lastRequest = () => server.requests.at(-1);
const lastMessages = () => JSON.stringify(lastRequest()?.messages);

beforeEach(async () => {
	agent = temp.agentDir;
	cwd = join(temp.path, "work");
	await mkdir(cwd);
	await disableBackground(agent);
	await writeConfigs(agent, {
		resources: { default_project_trust: "never" },
		model: { ...defaultModelConfig, retry: { enabled: false } },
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
	await writeModel(agent, server.url, provider, { apiKey: "test", models: [{ id: "basic" }] });
});
afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	try { await client?.host.dispose(); }
	finally { await server.close(); }
});

function currentRuntime() {
	const session = client.selected?.interactive?.runtime.session;
	if (!session) throw new Error("缺少会话");
	return session;
}

async function start(file?: string) {
	client = new AppHost().createClient();
	await client.host.start(cwd);
	if (file) await bindRequests(client).global.dispatch({ action: "openSession", path: file });
}

it("技能加载失败不发送任务，改用已安装的技能后展开任务模板", async () => {
	const skill = join(agent, "skills", "review");
	await mkdir(skill, { recursive: true });
	await writeFile(join(skill, "SKILL.md"), "---\nname: review\ndescription: 审查代码\n---\n先检查测试覆盖。");
	await mkdir(join(agent, "prompts"));
	await writeFile(join(agent, "prompts", "check.md"), "审查 $1 的改动，重点检查 ${@:2}");
	await start();
	await send("/skill:missing 检查代码");
	expect(server.requests).toHaveLength(0);
	await send('/skill:review\n  /check "src/app shell" 登录 退出');
	const messages = lastRequest()?.messages;
	expect(JSON.stringify(messages)).toContain("先检查测试覆盖。");
	expect(messages?.at(-1)?.content).toEqual([{ type: "text", text: "审查 src/app shell 的改动，重点检查 登录 退出" }]);
});

it("重载更新技能补全和冲突来源，隐藏命令仍可手动加载", async () => {
	await writeConfigs(agent, {
		resources: { default_project_trust: "always", enable_skill_commands: false },
		tools: { default_tools: ["skill"] },
	});
	const project = join(cwd, ".pi");
	for (const [dir, description] of [[agent, "PERSONAL"], [project, "PROJECT"]] as const) {
		await mkdir(join(dir, "skills", "demo"), { recursive: true });
		await writeFile(join(dir, "skills/demo/SKILL.md"), `---\nname: demo\ndescription: ${description}\n---\n${description} BODY`);
	}
	await start();
	const commands = () => snapshot().commands;
	const notices = () => replayEvents(client).findLast(e => e.type === "notices")?.value.map(item => item.text) ?? [];
	const personal = join(agent, "skills/demo/SKILL.md"), active = join(project, "skills/demo/SKILL.md");
	expect(commands().some(c => c.name === "skill:demo")).toBe(false);
	expect(commands().some(c => c.name === "skill")).toBe(true);
	expect(notices()).toContain(`技能 /skill:demo 同名冲突\n生效　项目 · ${active}\n忽略　个人 · ${personal}`);
	await expect(dispatch({ ...prompt("/skill:demo"), files: [{ name: "test.txt", text: "text" }] })).rejects.toThrow("命令不支持附件");
	await send("/skill:demo");
	expect(server.requests).toHaveLength(0);
	expect(snapshot().messages.at(-1)).toMatchObject({ role: "custom", view: "skill", content: expect.stringContaining("PROJECT BODY") });
	await send("检查");
	expect(lastMessages()).toContain("demo: PROJECT");
	await writeConfigs(project, { resources: { enable_skill_commands: true } });
	await reload();
	expect(commands()).toContainEqual({ name: "skill:demo", description: "PROJECT", origin: `项目 · ${active}` });
	expect(notices().filter(text => text.includes("同名冲突"))).toHaveLength(1);
	await writeConfigs(agent, { notices: { resources: false } });
	await reload();
	expect(notices().join("")).not.toContain("同名冲突");
	await send("/skill");
	expect(notices().join("")).toContain("Disclosed skills:");
	await writeConfigs(agent, { notices: {} });
	await rm(active);
	await reload();
	expect(notices().join("")).not.toContain("同名冲突");
	expect(commands()).toContainEqual({ name: "skill:demo", description: "PERSONAL", origin: `个人 · ${personal}` });
});

it("编辑同一服务的第二个协议，切换、重载、重开后按选定模型请求独立地址", async () => {
	const other = await startModelServer(() => ({ text: "RESPONSE" }));
	try {
		await start();
		const { global } = bindRequests(client);
		const original = (await global.query({ query: "modelServices" })).content;
		const content = JSON.stringify({ providers: { daily: {
			api: "openai-completions", baseUrl: server.url, apiKey: "test", extraBody: { custom_flag: 42, remove: 1 },
			models: [{ id: "basic" }, { id: "custom", baseUrl: other.url, api: "openai-responses", reasoning: true, defaultThinkingLevel: "low" }],
			modelOverrides: { custom: { defaultThinkingLevel: "high", dropParams: ["remove"], maxTokens: 512 } },
		} } });
		await global.dispatch({ action: "saveModelServices", original, content });
		await reload();
		expect(snapshot().scopedModels).toEqual(["daily/basic", "daily/custom"]);
		await dispatch({ action: "model", provider, id: "custom" });
		expect(snapshot()).toMatchObject({ thinking: "high", modelTools: ["read"] });
		await dispatch({ action: "thinking", level: "medium" });
		await send("first");
		const file = sessionFile(client);
		await client.host.dispose();
		await start(file);
		expect(snapshot()).toMatchObject({ model: { provider, id: "custom" }, thinking: "medium", modelTools: ["read"] });
		await send("second");
		expect(server.requests).toHaveLength(0);
		expect(other.requests).toHaveLength(2);
		for (const request of other.requests) {
			expect(request).toMatchObject({ model: "custom", custom_flag: 42, max_output_tokens: 512, input: expect.any(Array) });
			expect(request).not.toHaveProperty("remove");
		}
		expect(snapshot().messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "RESPONSE" }] });
		await bindRequests(client).global.dispatch({ action: "saveModelServices", original: content, content: '{"providers":{}}' });
		await reload();
		expect(snapshot().models.some(model => model.provider === provider)).toBe(false);
		expect(snapshot().model?.provider).not.toBe(provider);
	} finally { await other.close(); }
});

async function continueEdited(manager: SessionManager) {
	const file = manager.getSessionFile();
	await start(file);
	await dispatch({ action: "settings", changes: { "compaction.enabled": true } });
	await send("CONTINUE");
	const history = SessionManager.open(file).getBranch();
	const request = lastMessages();
	expect(request).toContain("CONTINUE");
	return { history, request };
}

it("重开已编辑的溢出回复时按原条目 ID 隐藏失败尝试", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendMessage({ role: "user", content: "ORIGINAL_REQUEST", timestamp: 1 });
	const failed = manager.appendMessage({
		...assistant([{ type: "text", text: "ORIGINAL_FAILURE" }], "error"), provider, model: "basic",
		errorMessage: "Input length exceeds the model's maximum context length of 128000 tokens",
	});
	appendPiReplacement(manager, failed.id, "EDITED_FAILURE");
	const { history, request } = await continueEdited(manager);
	expect(history).toContainEqual(failed);
	expect(history).toContainEqual(expect.objectContaining({ type: "context_edit", targetId: failed.id, replacement: null }));
	expect(request).toContain("ORIGINAL_REQUEST");
	expect(request).not.toContain("ORIGINAL_FAILURE");
	expect(request).not.toContain("EDITED_FAILURE");
});

it("重开被截断的工具调用时，连同 Pi 编辑过的工具结果一起隐藏", async () => {
	const manager = SessionManager.create(cwd);
	manager.appendMessage({ role: "user", content: "READ", timestamp: 1 });
	const failed = manager.appendMessage({ ...assistant([call], "length"), provider, model: "basic" });
	const output = manager.appendMessage(result);
	appendPiReplacement(manager, output.id, "EDITED_RESULT");
	const { history, request } = await continueEdited(manager);
	const hidden = history.flatMap(entry => entry.type === "context_edit" && entry.replacement === null ? [entry.targetId] : []);
	expect(hidden).toEqual([failed.id, output.id]);
	expect(request).not.toContain("EDITED_RESULT");
});

it("压缩保存 system、用量和保留区间，重开只向模型发送摘要和保留的历史", async () => {
	await start();
	await send("!printf VISIBLE_SHELL");
	await send("!!printf HIDDEN_SHELL");
	await send("FIRST_TO_SUMMARIZE");
	const first = lastMessages();
	expect(first).toContain("VISIBLE_SHELL");
	expect(first).not.toContain("HIDDEN_SHELL");
	await send("KEPT_QUESTION_123456789");
	const file = sessionFile(client);
	const prefix = await readFile(file, "utf8");
	await send("/compact KEEP_FOCUS");
	const summaryRequest = JSON.stringify(lastRequest());
	for (const value of ["FIRST_TO_SUMMARIZE", "VISIBLE_SHELL", "KEEP_FOCUS"]) expect(summaryRequest).toContain(value);
	for (const value of ["HIDDEN_SHELL", "KEPT_QUESTION"]) expect(summaryRequest).not.toContain(value);
	await client.host.dispose();
	expect((await readFile(file, "utf8")).startsWith(prefix)).toBe(true);
	const history = SessionManager.open(file).getBranch();
	const kept = history.findLast(e => e.type === "message" && e.message.role === "user");
	expect(history.at(-1)).toMatchObject({ type: "compaction", summary: "SUMMARY", firstKeptEntryId: kept?.id,
		usage: { totalTokens: 54 }, systemMessage: { role: "system", toolsAdded: [{ name: "read" }] } });
	await start(file);
	expect(snapshot().context?.tokens).toBeNull();
	await send("AFTER_COMPACTION");
	const request = lastRequest();
	expect(request?.tools?.map(t => t.function.name)).toEqual(["read"]);
	const messages = JSON.stringify(request?.messages);
	for (const value of ["<summary>", "SUMMARY", "KEPT_QUESTION", "AFTER_COMPACTION"]) expect(messages).toContain(value);
	for (const value of ["FIRST_TO_SUMMARIZE", "VISIBLE_SHELL", "HIDDEN_SHELL"]) expect(messages).not.toContain(value);
	expect(snapshot().context?.tokens).toBe(54);

	if (!kept) throw new Error("缺少保留条目");
	await client.host.dispose();
	appendPiReplacement(SessionManager.open(file), kept.id, "EDITED_QUESTION");
	await start(file);
	await send("/compact");
	const update = lastMessages();
	expect(update).toContain("<previous-summary>");
	expect(update).toContain("EDITED_QUESTION");
	expect(update).not.toContain("KEPT_QUESTION");
	await send("AFTER_SECOND");
	const next = lastMessages();
	expect(next.match(/<summary>/g)).toHaveLength(1);
	expect(next).toContain("AFTER_COMPACTION");
	expect(next).not.toContain("EDITED_QUESTION");
});

it("新建继承当前模型偏好，分支沿用起点的偏好并回填用户原文", async () => {
	await writeModel(agent, server.url, "openai", { models: [{ id: "fixture", reasoning: true }] });
	const project = join(cwd, "project");
	await mkdir(project);
	const history = SessionManager.create(project);
	history.appendModelChange("openai", "fixture");
	history.appendThinkingLevelChange("low");
	history.appendCustomEntry(CODEX_SPEED_ENTRY, "fast");
	const first = history.appendMessage({ role: "user", timestamp: 1, content: "旧问题" });
	const second = history.appendMessage({ role: "user", timestamp: 2, content: [{ type: "text", text: "原文" }] });
	appendPiReplacement(history, second.id, "替换内容");
	const path = history.getSessionFile();
	await start(path);
	await dispatch({ action: "thinking", level: "high" });
	await dispatch({ action: "codexSpeed", speed: "ultrafast" });
	await dispatch({ action: "new" });
	expect(snapshot()).toMatchObject({ model: { provider: "openai", id: "fixture" }, thinking: "high", codexSpeed: "ultrafast", messages: [] });
	await bindRequests(client).global.dispatch({ action: "openSession", path });
	const edits: string[] = [];
	client.subscribe(event => { if (event.type === "editor") edits.push(event.text); });
	await dispatch({ action: "fork", entryId: second.id });
	expect(snapshot()).toMatchObject({ thinking: "low", codexSpeed: "fast", messages: [first.message] });
	expect(edits).toEqual(["原文"]);
});

it("分支摘要预留量耗尽模型窗口时不发送请求，保留原分支", async () => {
	await writeConfigs(agent, { session: { branch_summary: { reserve_tokens: 128000 } } });
	await start();
	await send("COMMON");
	const target = snapshot().leafId;
	if (!target) throw new Error("缺少分支");
	await send("OTHER_BRANCH");
	const { leafId } = snapshot();
	const before = server.requests.length;
	await expect(dispatch({ action: "navigate", entryId: target, summary: { kind: "default" } })).rejects.toThrow("branch_summary.reserve_tokens");
	expect(server.requests).toHaveLength(before);
	expect(snapshot()).toMatchObject({ leafId, compacting: false });
});

it("分支摘要引用原叶，JSONL 仅导出当前分支", async () => {
	await start();
	await send("COMMON");
	const manager = currentRuntime().sessionManager;
	const target = manager.getLeafId();
	if (!target) throw new Error("缺少分支");
	await send("OTHER_BRANCH");
	const old = manager.getLeafId();
	await dispatch({ action: "navigate", entryId: target, summary: { kind: "default" } });
	expect(manager.getBranch().at(-1)).toMatchObject({ type: "branch_summary", parentId: target, fromId: old, summary: expect.stringContaining("SUMMARY") });
	await send("CURRENT_BRANCH");
	const request = JSON.stringify(lastRequest());
	expect(request).toContain("SUMMARY");
	expect(request).not.toContain("OTHER_BRANCH");
	const { content: jsonl } = await query({ query: "export", format: "jsonl" });
	expect(jsonl).toContain("CURRENT_BRANCH");
	expect(jsonl).not.toContain("OTHER_BRANCH");
});

it("关闭宿主时结束凭据输入，不写入未完成的登录", async () => {
	await start();
	const login = dispatch({ action: "login", provider, type: "api_key" });
	await expect.poll(() => readDialogs(client).length).toBe(1);
	await client.host.dispose();
	await login;
	expect(JSON.parse(await readFile(join(agent, "auth.json"), "utf8"))).not.toHaveProperty(provider);
});

it("llama.cpp 仅通过自定义服务接入，按配置的地址和模型请求", async () => {
	await start();
	expect(currentRuntime().modelRuntime.collection.getProvider("llama.cpp")).toBeUndefined();
	await writeModel(agent, server.url, "llama.cpp", { apiKey: "local", models: [{ id: "local-model" }] });
	await reload();
	await dispatch({ action: "model", provider: "llama.cpp", id: "local-model" });
	await send("test");
	expect(lastRequest()?.model).toBe("local-model");
});

it.each([
	{ defaultModel: "b", favorites: ["daily/a"] },
	{ defaultModel: "missing", favorites: ["daily/b", "daily/a"] },
])("默认模型 $defaultModel 优先，失效时按常用顺序回退，切回模型恢复分支偏好", async ({ defaultModel, favorites }) => {
	await writeConfigs(agent, { model: { default_provider: provider, default_model: defaultModel, enabled_models: favorites, default_thinking_level: "low" } });
	await writeModel(agent, server.url, provider, { apiKey: "test", models: [
		{ id: "a", reasoning: true }, { id: "b", reasoning: true, defaultThinkingLevel: "high" },
	] });
	await start();
	expect(snapshot()).toMatchObject({ model: { id: "b" }, thinking: "high", scopedModels: favorites });
	await dispatch({ action: "thinking", level: "medium" });
	await dispatch({ action: "model", provider, id: "a" });
	expect(snapshot().thinking).toBe("low");
	await dispatch({ action: "model", provider, id: "b" });
	expect(snapshot().thinking).toBe("medium");
});

async function loginWithKey(provider: string) {
	const login = dispatch({ action: "login", provider, type: "api_key" });
	const dialog = await singleDialog(client);
	await dispatch({ action: "dialog", id: dialog.id, value: "secret" });
	await login;
}

function clearProviderCredentials() {
	for (const key of Object.keys(process.env)) if (/(KEY|TOKEN|CREDENTIALS)$/.test(key)) vi.stubEnv(key, undefined);
}

it("首次登录选中可用模型并刷新通配符，保留原全局默认", async () => {
	clearProviderCredentials();
	await rm(join(agent, "models.json"));
	await writeConfigs(agent, { model: { default_provider: provider, default_model: "missing", enabled_models: ["openai/*"] } });
	await start();
	expect(snapshot().model).toBeNull();
	await loginWithKey("openai");
	const loggedIn = snapshot();
	expect(loggedIn.model?.provider).toBe("openai");
	expect(loggedIn.scopedModels).toContain(`openai/${loggedIn.model?.id}`);
	expect(loggedIn.defaultModel.id).toBe("missing");
	expect(loggedIn.modelScopeChanged).toBe(false);
});

it("首次登录优先选服务推荐的可用聊天模型，不修改全局默认", async () => {
	clearProviderCredentials();
	await rm(join(agent, "models.json"));
	await start();
	vi.stubEnv("PI_OFFLINE", undefined);
	const models = currentRuntime().modelRuntime.collection.getModels("radius").slice(0, 2);
	const recommended = models[1]?.id;
	if (!recommended) throw new Error("缺少可供推荐的模型");
	vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ baseUrl: "https://radius.pi.dev/v1", models, defaultModel: recommended }));
	await loginWithKey("radius");
	expect(snapshot().model).toMatchObject({ provider: "radius", id: recommended });
	expect(snapshot().defaultModel.id).toBe("basic");
});

it("登录仅联网刷新目标服务，目录失败仍可用静态模型且不替换当前选择", async () => {
	clearProviderCredentials();
	vi.stubEnv("ANTHROPIC_API_KEY", "fixture");
	await start();
	vi.stubEnv("PI_OFFLINE", undefined);
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 403 }));
	await loginWithKey("openai");
	expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/api/models/providers/openai"]);
	expect(snapshot().models.some(model => model.provider === "openai")).toBe(true);
	expect(snapshot().model?.provider).toBe(provider);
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
	await start();
	vi.stubEnv("PI_OFFLINE", undefined);
	const response = Promise.withResolvers<Response>();
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => response.promise);
	const first = dispatch({ action: "refreshModelCatalog" });
	const second = dispatch({ action: "refreshModelCatalog" });
	await expect.poll(() => fetch.mock.calls.length).toBe(1);
	if (edited) await dispatch({ action: "scopeModels", models: ["daily/basic"] });
	const model = currentRuntime().modelRuntime.getAvailableSnapshot().find(model => model.provider === "openai");
	response.resolve(Response.json([{ ...model, id: "catalog-new" }], { headers: { "last-modified": "Tue, 01 Jan 2030 00:00:00 GMT" } }));
	await Promise.all([first, second]);
	expect(snapshot().models.some(model => model.id === "catalog-new")).toBe(true);
	if (edited) expect(snapshot().scopedModels).toEqual(["daily/basic"]);
	else expect(snapshot().scopedModels).toContain("openai/catalog-new");
	expect(snapshot().modelScopeChanged).toBe(true);
	await dispatch({ action: "refreshModelCatalog" });
	expect(fetch).toHaveBeenCalledTimes(1);
});

function firstAnswer() {
	const answer = currentRuntime().sessionManager.getBranch().find(e => e.type === "message" && e.message.role === "assistant");
	if (!answer) throw new Error("缺少分支");
	return answer;
}

const overloaded = () => Response.json({ error: { message: "overloaded" } }, { status: 503 });

async function startRetry(baseDelaySeconds: number, prepareSummary = false) {
	const retry = { enabled: true, max_retries: 1, base_delay_seconds: baseDelaySeconds, provider: { max_retries: 0 } };
	await writeConfigs(agent, { model: { ...defaultModelConfig, retry } });
	await start();
	const session = currentRuntime();
	if (prepareSummary) {
		await send("COMMON");
		await send("OTHER_BRANCH");
	}
	vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(overloaded());
	return session;
}

it.each(["append", "replace"] as const)("分支总结按 %s 处理要求，重试成功后清除进度", async kind => {
	const session = await startRetry(0.03, true);
	const target = firstAnswer();
	const states: ReturnType<typeof snapshot>["compacting"][] = [];
	session.subscribe(event => {
		if (event.type.startsWith("summarization_retry_")) states.push(snapshot().compacting);
	});
	await dispatch({ action: "navigate", entryId: target.id, summary: { kind, text: "重点保留结论" } });
	expect(states).toEqual([
		{ kind: "branchSummary", retry: { attempt: 1, maxAttempts: 1, retryAt: expect.any(Number) } },
		{ kind: "branchSummary", retry: { attempt: 1, maxAttempts: 1, retryAt: null } },
		{ kind: "branchSummary", retry: null },
	]);
	expect(snapshot().compacting).toBe(false);
	const request = lastMessages();
	expect(request).toContain("重点保留结论");
	expect(request.includes("Create a structured summary of this conversation branch")).toBe(kind === "append");
});

it("分支总结退避时可重连和取消，保留原分支", async () => {
	const session = await startRetry(30, true);
	const old = session.sessionManager.getLeafId();
	const target = firstAnswer();
	const pending = dispatch({ action: "navigate", entryId: target.id, summary: { kind: "default" } });
	try {
		await expect.poll(() => snapshot().compacting).toMatchObject({ kind: "branchSummary", retry: { attempt: 1 } });
	} finally {
		await dispatch({ action: "abort" });
		await pending;
	}
	expect(snapshot()).toMatchObject({ compacting: false, leafId: old, running: false });
	expect(server.requests).toHaveLength(2);
});

it("手动压缩耗尽重试次数后清理状态，允许再次压缩", async () => {
	await startRetry(0.01, true);
	vi.mocked(globalThis.fetch).mockResolvedValueOnce(overloaded());
	const states: ReturnType<typeof snapshot>["compacting"][] = [];
	client.subscribe(event => { if (event.type === "snapshot" && event.value) states.push(event.value.compacting); });
	await expect(send("/compact")).rejects.toThrow("overloaded");
	expect(states).toContainEqual({ kind: "compaction", retry: { attempt: 1, maxAttempts: 1, retryAt: expect.any(Number) } });
	expect(snapshot().compacting).toBe(false);
	await send("/compact");
	expect(snapshot().compacting).toBe(false);
});

it("服务过载时重试，读取文件后才结束，保留失败记录且不重复发送原问题", async () => {
	await writeFile(join(cwd, "retry.txt"), "RETRY_TOOL_RESULT");
	const session = await startRetry(0.005);
	await send("RETRY_QUESTION");
	expect(snapshot()).toMatchObject({ running: false, retrying: false });
	const history = session.sessionManager.getBranch();
	const error = history.find(e => e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "error");
	expect(error).toBeDefined();
	expect(history).toContainEqual(expect.objectContaining({ type: "context_edit", targetId: error?.id, replacement: null }));
	expect(server.requests).toHaveLength(2);
	expect(lastMessages()).toContain("RETRY_TOOL_RESULT");
	expect(history.filter(e => e.type === "message" && e.message.role === "toolResult")).toHaveLength(1);
	const messages = JSON.stringify(server.requests[0]?.messages);
	expect(messages.match(/RETRY_QUESTION/g)).toHaveLength(1);
	expect(messages).not.toContain("overloaded");
	expect(snapshot().messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "ANSWER" }] });
});

it("重试请求进行中停止会话，取消在途请求并结束重试", async () => {
	await startRetry(0.005);
	const started = Promise.withResolvers<void>();
	vi.mocked(globalThis.fetch).mockImplementationOnce(async (_url, init) => {
		started.resolve();
		return new Promise((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
		});
	});
	const pending = send("FIRST");
	await started.promise;
	await dispatch({ action: "abort" });
	await pending;
	expect(snapshot()).toMatchObject({ running: false, retrying: false });
});

it("在退避开始时停止会话，后续提问不再重发失败的请求", async () => {
	await startRetry(30);
	const pending = send("RETRY_QUESTION");
	await expect.poll(() => snapshot().retrying).toBe(true);
	await dispatch({ action: "abort" });
	await pending;
	expect(snapshot()).toMatchObject({ running: false, retrying: false });
	expect(server.requests).toHaveLength(0);
	await send("NEXT_QUESTION");
	expect(server.requests).toHaveLength(1);
	expect(snapshot().messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "ANSWER" }] });
});

it("用户命令保留非零退出码和完整日志，模型只收到截断的 UTF-8 尾部", async () => {
	await start();
	await writeFile(join(cwd, "long.txt"), "START_OF_LOG" + "界".repeat(30000) + "END_OF_LOG");
	await send("!cat long.txt; exit 7");
	const entry = currentRuntime().sessionManager.getBranch().at(-1);
	if (entry?.type !== "message" || entry.message.role !== "bashExecution") throw new Error("缺少命令记录");
	const message = entry.message;
	if (!message.fullOutputPath) throw new Error("缺少完整输出");
	try {
		expect(message).toMatchObject({ exitCode: 7, cancelled: false, truncated: true });
		expect(message.output).not.toContain("�");
		expect(message.output).not.toContain("START_OF_LOG");
		expect(message.output).toMatch(/界END_OF_LOG$/);
		expect(await readFile(message.fullOutputPath, "utf8")).toBe(await readFile(join(cwd, "long.txt"), "utf8"));
		await send("check");
		const messages = lastMessages();
		expect(messages).toContain("END_OF_LOG");
		expect(messages).not.toContain("START_OF_LOG");
	} finally { await rm(message.fullOutputPath); }
});
