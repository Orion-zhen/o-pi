import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import type { GuiHostEvent } from "../../../../src/gui/shared/protocol/events.ts";
import { SessionManager } from "../../../../src/harness/session/manager.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";
import { readDialogs, readSnapshot } from "../read-snapshot.ts";

const temp = useTempDir("opi-daily-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let host: GuiHost;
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
	await writeFile(join(agent, "settings.json"), JSON.stringify({
		defaultProjectTrust: "never", defaultProvider: provider, defaultModel: "basic", defaultThinkingLevel: "off",
		enabledModels: ["daily/*"], defaultTools: ["read"], extensions: ["-builtin:tool-search"], retry: { enabled: false },
		compaction: { enabled: false, keepRecentTokens: 6 },
	}));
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
	host = new GuiHost();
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

it("GUI 编辑同一服务的第二个协议，切换、重载、重开后按选定模型请求独立地址", async () => {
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
		host = new GuiHost();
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
	host = new GuiHost();
	client = await start(file);
	expect(readSnapshot(client).context?.tokens).toBeNull();
	await dispatchCurrent(client, prompt("AFTER_COMPACTION"));
	const request = server.requests.at(-1);
	expect(request?.tools?.map(t => t.function.name)).toEqual(["read"]);
	const messages = JSON.stringify(request?.messages);
	for (const value of ["<summary>", "SUMMARY", "KEPT_QUESTION", "AFTER_COMPACTION"]) expect(messages).toContain(value);
	for (const value of ["FIRST_TO_SUMMARIZE", "VISIBLE_SHELL", "HIDDEN_SHELL"]) expect(messages).not.toContain(value);
	expect(readSnapshot(client).context?.tokens).toBe(54);

	const manager = client.selected?.execution?.runtime.session.sessionManager;
	if (!manager || !kept) throw new Error("缺少保留条目");
	manager.appendContextEdit(kept.id, { content: "EDITED_QUESTION" });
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

it("分支摘要引用原叶，HTML 保留兄弟分支，JSONL 仅含当前分支", async () => {
	const client = await start();
	const events: GuiHostEvent[] = [];
	client.subscribe(event => events.push(event));
	await dispatchCurrent(client, prompt("COMMON"));
	const manager = client.selected?.execution?.runtime.session.sessionManager;
	const target = manager?.getLeafId();
	if (!manager || !target) throw new Error("缺少分支");
	await dispatchCurrent(client, prompt("OTHER_BRANCH"));
	const old = manager.getLeafId();
	await dispatchCurrent(client, { action: "navigate", entryId: target, summarize: true });
	expect(manager.getBranch().at(-1)).toMatchObject({ type: "branch_summary", parentId: target, fromId: old, summary: expect.stringContaining("SUMMARY") });
	await dispatchCurrent(client, prompt("CURRENT_BRANCH"));
	const request = JSON.stringify(server.requests.at(-1));
	expect(request).toContain("SUMMARY");
	expect(request).not.toContain("OTHER_BRANCH");
	const download = async (format: "html" | "jsonl") => {
		await dispatchCurrent(client, { action: "export", format });
		const event = events.findLast(e => e.type === "download");
		if (!event) throw new Error("缺少导出文件");
		return event.content;
	};
	const jsonl = await download("jsonl");
	expect(jsonl).toContain("CURRENT_BRANCH");
	expect(jsonl).not.toContain("OTHER_BRANCH");
	const html = await download("html");
	const data = html.match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/)?.[1];
	if (!data) throw new Error("缺少 HTML 会话数据");
	const tree = JSON.parse(Buffer.from(data, "base64").toString("utf8"));
	expect(tree.leafId).toBe(manager.getLeafId());
	expect(tree.entries).toEqual(JSON.parse(JSON.stringify(manager.getEntries())));
	expect(html).not.toMatch(/\{\{(?:MARKED_JS|JS|CSS|THEME_VARS|SESSION_DATA)\}\}/);
});

it("关闭宿主时结束凭据输入，不写入未完成的登录", async () => {
	const client = await start();
	const login = dispatchCurrent(client, { action: "login", provider, type: "api_key" });
	await expect.poll(() => readDialogs(client).length).toBe(1);
	await host.dispose();
	await login;
	expect(JSON.parse(await readFile(join(agent, "auth.json"), "utf8"))).not.toHaveProperty(provider);
});

it("登录 llama.cpp 后立即显示路由器模型，注销后移除可用凭据", async () => {
	const client = await start();
	vi.stubEnv("PI_OFFLINE", undefined);
	vi.stubEnv("LLAMA_BASE_URL", undefined);
	const router = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
		expect(new Headers(init?.headers).get("authorization")).toBe("Bearer secret");
		if (String(url) === "https://router.test/models") return Response.json({
			data: [{ id: "fixture", status: { value: "loaded" }, context_length: 16384 }],
		});
		if (String(url).startsWith("https://router.test/props")) return Response.json({ chat_template: "enable_thinking" });
		throw new Error(String(url));
	});
	const provider = "llama.cpp";
	const login = dispatchCurrent(client, { action: "login", provider, type: "api_key" });
	for (const value of ["https://router.test/v1", "secret"]) {
		await expect.poll(() => readDialogs(client).length).toBe(1);
		const [dialog] = readDialogs(client);
		if (!dialog) throw new Error("缺少登录输入框");
		await dispatchCurrent(client, { action: "dialog", id: dialog.id, value });
	}
	await login;
	expect(JSON.parse(await readFile(join(agent, "auth.json"), "utf8"))[provider]).toMatchObject({
		type: "api_key", key: "secret", env: { LLAMA_BASE_URL: "https://router.test" },
	});
	expect(readSnapshot(client).models.filter(model => model.provider === provider)).toMatchObject([{ id: "fixture" }]);
	expect(router.mock.calls.some(([url]) => String(url).includes("/props?model=fixture"))).toBe(true);
	await dispatchCurrent(client, { action: "logout", provider });
	expect(JSON.parse(await readFile(join(agent, "auth.json"), "utf8"))).not.toHaveProperty([provider]);
	expect(readSnapshot(client).models.some(model => model.provider === provider)).toBe(false);
});

async function startRetry(baseDelayMs: number) {
	const file = join(agent, "settings.json");
	const settings = JSON.parse(await readFile(file, "utf8"));
	settings.retry = { enabled: true, maxRetries: 1, baseDelayMs, provider: { maxRetries: 0 } };
	await writeFile(file, JSON.stringify(settings));
	const client = await start();
	const session = client.selected?.execution?.runtime.session;
	if (!session) throw new Error("缺少会话");
	vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: { message: "overloaded" } }, { status: 503 }));
	return { client, session };
}

it("服务过载时重试，读取文件后才结束，保留失败记录且不重复发送原问题", async () => {
	await writeFile(join(cwd, "retry.txt"), "RETRY_TOOL_RESULT");
	const { client, session } = await startRetry(5);
	const events: string[] = [];
	session.subscribe(event => { events.push(event.type); });
	await dispatchCurrent(client, prompt("RETRY_QUESTION"));
	expect(events.filter(type => type.startsWith("auto_retry") || type === "agent_settled")).toEqual(["auto_retry_start", "auto_retry_end", "agent_settled"]);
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

it("在退避开始时停止会话，后续提问不再重发失败的请求", async () => {
	const { client, session } = await startRetry(30_000);
	const results: boolean[] = [];
	session.subscribe(event => {
		if (event.type === "auto_retry_end") results.push(event.success);
	});
	const pending = dispatchCurrent(client, prompt("RETRY_QUESTION"));
	await expect.poll(() => session.recovery.isRetrying).toBe(true);
	await dispatchCurrent(client, { action: "abort" });
	await pending;
	expect(results).toEqual([false]);
	expect(session.isIdle).toBe(true);
	expect(server.requests).toHaveLength(0);
	await dispatchCurrent(client, prompt("NEXT_QUESTION"));
	expect(server.requests).toHaveLength(1);
	expect(readSnapshot(client).messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "ANSWER" }] });
});

it("用户命令保留非零退出码和完整日志，模型只收到截断的 UTF-8 尾部", async () => {
	const client = await start();
	await writeFile(join(cwd, "long.txt"), "START_OF_LOG" + "界".repeat(30000) + "END_OF_LOG");
	await dispatchCurrent(client, prompt("!cat long.txt; exit 7"));
	const entry = client.selected?.execution?.runtime.session.sessionManager.getBranch().at(-1);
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
