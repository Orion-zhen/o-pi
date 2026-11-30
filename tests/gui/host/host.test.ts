import "../../harness/approval/fixture.ts";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createCanvas } from "@napi-rs/canvas";
import { readSnapshot } from "./read-snapshot.ts";
import { collectSessionState } from "../../../src/tui/shell/snapshot.ts";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GuiHost } from "../../../src/gui/host/host.ts";
import type { GuiClient } from "../../../src/gui/host/client.ts";
import type { GuiEvent } from "../../../src/gui/shared/protocol/events.ts";
import { startModelServer, type ModelResponse } from "../../cli/model-server.ts";
import { deferred } from "../../helpers/async.ts";
import { storeSession } from "../helpers/session-fixture.ts";
import { assistant } from "../helpers/transcript-fixtures.ts";
import { locateTranscript } from "../../../src/gui/frontend/features/chat/transcript/transcript-location.ts";
import { historyDeletionTests } from "./catalog/deletion-cases.ts";
import { sidebarTests } from "./catalog/sidebar-cases.ts";
import { sshWorkspaceTests } from "./workspace/ssh-cases.ts";
import { workbenchTests } from "./workspace/workbench-cases.ts";
import { queueTests } from "./session/queue-cases.ts";
import { compactionTests } from "./session/compaction-cases.ts";
import { multiSessionTests } from "./session/multi-session-cases.ts";
import { newSessionTests } from "./session/new-session-cases.ts";
import { recoveryTests } from "./session/recovery-cases.ts";
import { changelogTests } from "./changelog-cases.ts";
import { settingsTests } from "./session/settings-cases.ts";
import { notificationTests } from "./session/notification-cases.ts";
import { loginTests } from "./session/login-cases.ts";
import { usageCreditTests } from "./session/usage-credit-cases.ts";
import { autoTitleTests } from "./session/auto-title-cases.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-gui-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_GUI_CONFIG", "PI_APPROVAL_GATE_CONFIG", "PI_OFFLINE");
let host: GuiClient;
let server: Awaited<ReturnType<typeof startModelServer>>;
let cwd: string;
let events: GuiEvent[];
let titleReply: () => ModelResponse | Promise<ModelResponse>;
let reviewReply: ModelResponse;

beforeEach(async () => {
	setTestHome(temp.path);
	cwd = await mkdtemp(path.join(process.cwd(), ".gui-test-"));
	const agentDir = path.join(temp.path, ".pi", "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.PI_GUI_CONFIG;
	delete process.env.PI_APPROVAL_GATE_CONFIG;
	process.env.PI_OFFLINE = "1";
	await mkdir(path.join(agentDir, "configs"), { recursive: true });
	await mkdir(cwd, { recursive: true });
	titleReply = () => ({ text: "检查文件并写入结果" });
	reviewReply = { tool: "submit_review", args: { decision: "deny", reason: "只要求预览，不应写入。" } };
	server = await startModelServer((request) => {
		// token 计数探测不含 messages，不能当作标题或压缩请求。
		if (!request.tools) return Array.isArray(request.messages) ? titleReply() : { text: "" };
		if (request.tools.some(tool => tool.function.name === "submit_review")) return reviewReply;
		const lastUser = request.messages.findLastIndex((message) => message.role === "user");
		const tools = request.messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
		if (tools === 0) return { tool: "read", args: { path: "input.txt" } };
		if (tools === 1) return { tool: "write", args: { path: "output.txt", content: "GUI SDK result\n" } };
		return { text: "GUI completed" };
	});
	await writeFile(path.join(cwd, "input.txt"), "input\n");
	await writeFile(
		path.join(agentDir, "settings.json"),
		JSON.stringify({
			defaultProjectTrust: "never",
			defaultProvider: "gui-fixture",
			defaultModel: "test",
			defaultThinkingLevel: "off",
			compaction: { enabled: false },
			retry: { enabled: false },
		}),
	);
	await writeFile(
		path.join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				"gui-fixture": {
					baseUrl: server.url,
					api: "openai-completions",
					apiKey: "private-fixture-secret",
					models: ["test", "second", "third"].map((id) => ({
						id,
						name: id,
						reasoning: false,
						input: ["text", "image"],
						contextWindow: 128000,
						maxTokens: 4096,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					})),
				},
			},
		}),
	);
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
	host = new GuiHost().createClient();
	events = [];
	host.subscribe((event) => events.push(event));
	await host.host.start(cwd);
});
afterEach(async () => {
	await host?.host.dispose();
	await server?.close();
	await rm(cwd, { recursive: true, force: true });
});

const prompt = (text: string) => ({ action: "prompt", text, images: [], files: [], behavior: "followUp" });

historyDeletionTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), events }));
sidebarTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), events }));
workbenchTests(() => ({ host, cwd }));
sshWorkspaceTests(() => ({ host, cwd }));
queueTests(() => ({ host, agentDir: path.join(temp.path, ".pi", "agent") }));
compactionTests(() => ({ host, events, setSummaryReply: (reply) => { titleReply = reply; } }));
multiSessionTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent") }));
newSessionTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent") }));
recoveryTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), events }));
changelogTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent") }));
settingsTests(() => ({ host, agentDir: path.join(temp.path, ".pi", "agent") }));
notificationTests(() => ({ host, agentDir: path.join(temp.path, ".pi", "agent") }));
loginTests(() => ({ host, events }));
usageCreditTests(() => ({ host, events }));
autoTitleTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), requests: server.requests, setReply: (reply) => { titleReply = reply; } }));

describe("GUI 直接使用 SDK", () => {
	it("快照只投影累计 tokens、费用和来源，并计入后台用量", () => {
		expect(readSnapshot(host).stats).toEqual({ tokens: 0, cost: 0, costFromProvider: false });
		const usage = assistant([]).usage;
		usage.cost.total = 0.25;
		usage.cost.totalFromProvider = true;
		host.runtime.session.sessionManager.appendUsage("cache_warm", "test", "test", usage);
		expect(readSnapshot(host).stats).toEqual({ tokens: 2, cost: 0.25, costFromProvider: true });
	});
	it("认证能力区分仅 OAuth、仅 API Key 和两者兼有的 provider", () => {
		expect(readSnapshot(host).providers).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: "openai-codex", apiKey: false, oauth: true }),
			expect.objectContaining({ id: "gui-fixture", apiKey: true, oauth: false }),
			expect.objectContaining({ id: "anthropic", apiKey: true, oauth: true }),
		]));
	});
	const nonShellTools = ["edit", "find", "grep", "ls", "read", "skill", "webfetch", "websearch", "write"];
	const defaultTools = [process.platform === "win32" ? "powershell" : "bash", ...nonShellTools];
	it.each([
		{ defaults: undefined, expected: defaultTools },
		{ defaults: [], expected: [] },
		{ defaults: ["read"], expected: ["read"] },
		{ defaults: ["-bash"], expected: defaultTools.filter((name) => name !== "bash") },
		{ defaults: ["-powershell"], expected: defaultTools.filter((name) => name !== "powershell") },
		{ defaults: ["read", "bash", "-bash", "+find"], expected: ["find", "read"] },
	])("GUI 初始集合尊重 opi 默认和显式配置：$defaults", async ({ defaults, expected }) => {
		const file = path.join(temp.path, ".pi", "agent", "settings.json");
		const settings = JSON.parse(await readFile(file, "utf8"));
		await writeFile(file, JSON.stringify({ ...settings, ...(defaults === undefined ? {} : { defaultTools: defaults }) }));
		await host.dispatch({ action: "new" });
		expect(readSnapshot(host).modelTools.toSorted()).toEqual(expected.toSorted());
		expect(host.runtime.session.getActiveToolNames()).not.toContain("codemode");
		expect(host.runtime.session.getActiveToolNames()).not.toContain("subagent");
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...settings, ...(defaults === undefined ? {} : { defaultTools: defaults }) });
	});
	it.each([
		{ defaults: undefined, enabled: true },
		{ defaults: ["-bash"], enabled: true },
		{ defaults: ["read"], enabled: false },
		{ defaults: [], enabled: false },
	])("工具默认值沿用扩展注册行为，不依赖固定名单：$defaults", async ({ defaults, enabled }) => {
		const agentDir = path.join(temp.path, ".pi", "agent");
		const directory = path.join(agentDir, "extensions");
		await mkdir(directory, { recursive: true });
		await writeFile(path.join(directory, "probe.ts"), `export default (pi) => pi.registerTool({name:"custom_probe",label:"Probe",description:"Test default activation",parameters:{type:"object",properties:{}},
				async execute() { return {content:[{type:"text",text:"done"}],details:{}}; }});`);
		const file = path.join(agentDir, "settings.json");
		const settings = JSON.parse(await readFile(file, "utf8"));
		await writeFile(file, JSON.stringify({ ...settings, ...(defaults === undefined ? {} : { defaultTools: defaults }) }));
		await host.dispatch({ action: "new" });
		expect(host.runtime.session.getAllTools().map((tool) => tool.name)).toContain("custom_probe");
		expect(host.runtime.session.getActiveToolNames().includes("custom_probe")).toBe(enabled);
	});
	it("输入历史去重并提升到最新，斜杠命令不记录，重载后保持一致", async () => {
		await host.dispatch(prompt("first"));
		await host.dispatch(prompt("second"));
		await host.dispatch(prompt(" first "));
		expect(readSnapshot(host).history).toEqual(["second", "first"]);
		await host.dispatch(prompt("/tools"));
		expect(readSnapshot(host).history).toEqual(["second", "first"]);
		await host.dispatch({ action: "reload" });
		expect(readSnapshot(host).history).toEqual(["second", "first"]);
	});
	it("文本附件按原生格式前置，正文引用不展开，模型和历史保留原文", async () => {
		const text = "检查 @input.txt";
		const content = "@missing.txt\n# 标题\n$x$\n<script>内容</script>";
		await host.dispatch({ ...prompt(text), files: [{ name: "notes.md", text: content }] });
		const expected = `<file name="notes.md">\n${content}\n</file>\n检查 @input.txt`;
		expect(server.requests.find((request) => request.tools)?.messages.find((message) => message.role === "user")?.content).toEqual([{ type: "text", text: expected }]);
		const user = host.runtime.session.messages.find((message) => message.role === "user");
		expect(user?.content).toEqual([{ type: "text", text: expected }]);
		expect(readSnapshot(host).history).toEqual([text]);
		await host.dispatch({ action: "reload" });
		expect(host.runtime.session.messages.find((message) => message.role === "user")).toEqual(user);
		expect(readSnapshot(host).history).toEqual([text]);
	});
	it.each([
		{ text: "检查图片", imageCount: undefined, expected: "检查图片" },
		{ text: "", imageCount: undefined, expected: "" },
		{ text: "检查图片", imageCount: 1, expected: "检查图片" },
		{ text: "检查图片", imageCount: 3, expected: "[Image: primary only, 3 images total.]\n检查图片" },
	])("图片附件不添加文件标签，保留图片和 HEIC 提示：$imageCount / $text", async ({ text, imageCount, expected }) => {
		const data = createCanvas(1, 1).toBuffer("image/png").toString("base64");
		await host.dispatch({ ...prompt(text), images: [{ name: "image.png", data, mimeType: "image/png", imageCount }] });
		const content = [
			{ type: "text", text: expected },
			{ type: "image", data, mimeType: "image/png" },
		];
		const user = host.runtime.session.messages.find((message) => message.role === "user");
		expect(user?.content).toEqual(content);
		expect(server.requests.find((request) => request.tools)?.messages.find((message) => message.role === "user")?.content).toEqual([
			...(expected ? [{ type: "text", text: expected }] : []),
			{ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } },
		]);
		await host.dispatch({ action: "reload" });
		expect(host.runtime.session.messages.find((message) => message.role === "user")).toEqual(user);
	});
	it.each(["!printf command", "/name 不应改名", "/lsp status"])("添加文本附件后执行命令会拒绝且不产生副作用：%s", async (text) => {
		const before = readSnapshot(host);
		await expect(host.dispatch({ ...prompt(text), files: [{ name: "notes.txt", text: "附件原文" }] }))
			.rejects.toThrow("命令不支持附件，请移除附件后再执行。");
		const after = readSnapshot(host);
		expect(after.name).toBe(before.name);
		expect(after.messages).toEqual(before.messages);
		expect(after.history).toEqual(before.history);
		expect(server.requests).toEqual([]);
	});
	it("提示词模板携带文本附件时在 SDK 展开前拒绝", async () => {
		const directory = path.join(temp.path, ".pi", "agent", "prompts");
		await mkdir(directory, { recursive: true });
		await writeFile(path.join(directory, "attachment-template.md"), "请审查：$ARGUMENTS");
		await host.dispatch({ action: "reload" });
		const before = readSnapshot(host);
		await expect(host.dispatch({ ...prompt("/attachment-template 检查"), files: [{ name: "notes.txt", text: "附件原文" }] }))
			.rejects.toThrow("命令不支持附件，请移除附件后再执行。");
		expect(readSnapshot(host).messages).toEqual(before.messages);
		expect(readSnapshot(host).history).toEqual(before.history);
		expect(server.requests).toEqual([]);
	});
	it("子代理可用状态随 profile 重载更新，选择器与实际声明一致", async () => {
		const subagent = () => readSnapshot(host).tools.find((tool) => tool.name === "subagent");
		expect(subagent()).toMatchObject({ available: false, enabled: false });
		const directory = path.join(temp.path, ".pi", "agent", "agents");
		await mkdir(directory, { recursive: true });
		const file = path.join(directory, "reviewer.md");
		await writeFile(file, "---\nname: reviewer\ndescription: Review code\ntools: read\n---\nReview the requested file.\n");
		await host.dispatch({ action: "reload" });
		expect(subagent()).toMatchObject({ available: true });
		await host.dispatch({ action: "tool", name: "subagent", enabled: true });
		expect(subagent()).toMatchObject({ available: true, enabled: true });
		expect(host.runtime.session.getActiveToolNames()).toContain("subagent");
		await rm(file);
		await host.dispatch({ action: "reload" });
		expect(subagent()).toMatchObject({ available: false, enabled: false });
		expect(host.runtime.session.getActiveToolNames()).not.toContain("subagent");
	});
	it("虚拟模型保留选择，响应模型随路由变化并在重载后恢复", async () => {
		const directory = path.join(temp.path, ".pi", "agent", "extensions");
		await mkdir(directory, { recursive: true });
		await writeFile(path.join(directory, "router.ts"), `export default (pi) => pi.registerVirtualModel({
			provider: "router", id: "auto", name: "Auto",
			route: (request, ctx) => ({ model: ctx.modelRegistry.find("gui-fixture", request.reason === "user" ? "test" : "second"), thinkingLevel: "off" }),
		});`);
		await host.dispatch({ action: "reload" });
		await host.dispatch({ action: "model", provider: "router", id: "auto" });
		expect(readSnapshot(host)).toMatchObject({ model: { provider: "router", id: "auto" }, routedModel: null });
		await host.dispatch(prompt("检查 input.txt 并写入 output.txt"));
		const check = () => {
			expect(readSnapshot(host)).toMatchObject({
				model: { provider: "router", id: "auto" },
				routedModel: { model: { provider: "gui-fixture", id: "second" }, thinkingLevel: "off" },
			});
			expect(collectSessionState(host.runtime.session.extensionRunner.createContext(), "ready")).toMatchObject({
				modelId: "auto", modelProvider: "router",
				routedModel: { provider: "gui-fixture", id: "second", thinkingLevel: "off" },
			});
		};
		check();
		expect(server.requests.filter((request) => request.tools).map((request) => request.model)).toEqual(["test", "second", "second"]);
		await host.dispatch({ action: "reload" });
		check();
		for (const stopReason of ["error", "aborted"] as const) {
			host.runtime.session.sessionManager.appendMessage({
				...assistant([{ type: "text", text: "未完成响应" }], stopReason), provider: "gui-fixture", model: "third",
			});
		}
		host.runtime.session.refreshContext();
		check();
		for (const entry of host.runtime.session.sessionManager.getBranch()) {
			if (entry.type === "message" && entry.message.role === "assistant" && entry.message.model === "second")
				host.runtime.session.sessionManager.appendContextEdit(entry.id, null);
		}
		host.runtime.session.refreshContext();
		expect(readSnapshot(host).routedModel?.model.id).toBe("test");
		expect(collectSessionState(host.runtime.session.extensionRunner.createContext(), "ready").routedModel?.id).toBe("test");
		await host.dispatch({ action: "model", provider: "gui-fixture", id: "test" });
		expect(readSnapshot(host).routedModel).toBeNull();
		expect(collectSessionState(host.runtime.session.extensionRunner.createContext(), "ready")).not.toHaveProperty("routedModel");
	});

	it("上下文删除和替换不改写 GUI 历史，重载后仍能定位原始消息", async () => {
		const { session } = host.runtime;
		const manager = session.sessionManager;
		const userId = manager.appendMessage({ role: "user", content: "原始问题", timestamp: 1 });
		const replyId = manager.appendMessage(assistant([{ type: "text", text: "废弃尝试" }], "error"));
		manager.appendContextEdit(userId, { content: "模型实际问题" });
		manager.appendContextEdit(replyId, null);
		session.refreshContext();
		expect(JSON.stringify(session.messages)).toContain("模型实际问题");
		expect(JSON.stringify(session.messages)).not.toContain("废弃尝试");
		const check = () => {
			const snapshot = readSnapshot(host);
			expect(snapshot.messages).toContainEqual(expect.objectContaining({ role: "user", content: "原始问题" }));
			expect(JSON.stringify(snapshot.messages)).toContain("废弃尝试");
			expect(JSON.stringify(snapshot.messages)).not.toContain("模型实际问题");
			expect(locateTranscript(snapshot, replyId)).toMatchObject({ preview: false, entryIds: [userId, replyId] });
		};
		check();
		await host.dispatch({ action: "reload" });
		check();
	});

	it("prune 不再选择已被 SDK 从模型上下文删除的工具事务", async () => {
		await host.dispatch(prompt("检查 input.txt 并写入 output.txt"));
		const { session } = host.runtime;
		const manager = session.sessionManager;
		const before = readSnapshot(host).messages;
		for (const entry of manager.getBranch()) {
			if (entry.type !== "message") continue;
			const message = entry.message;
			if (message.role === "toolResult" || (message.role === "assistant" && message.content.some((block) => block.type === "toolCall"))) {
				manager.appendContextEdit(entry.id, null);
			}
		}
		session.refreshContext();
		await host.dispatch(prompt("/prune force"));
		expect(manager.getBranch().some((entry) => entry.type === "custom" && entry.customType === "prune")).toBe(false);
		expect(readSnapshot(host).messages).toEqual(before);
	});

	it("主任务结束后生成标题仍更新共享宿主快照与会话列表", async () => {
		const reply = deferred<ModelResponse>();
		titleReply = () => reply.promise;
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "auto-title.jsonc"), '{"enabled":true}');
		await host.dispatch({ action: "reload" });
		await host.dispatch(prompt("检查 input.txt 并写入 output.txt"));
		expect(host.runtime.session.sessionName).toBeUndefined();
		reply.resolve({ text: "检查文件并写入结果" });
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value).toContainEqual(
			expect.objectContaining({ path: host.runtime.session.sessionFile, title: "检查文件并写入结果" }),
		);
		await expect.poll(() => events.filter((event) => event.type === "snapshot").at(-1)?.value?.name).toBe("检查文件并写入结果");
	});

	it("后台命名失败只通知一次，主会话仍可继续且不重复命名", async () => {
		titleReply = () => ({ text: "" });
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "auto-title.jsonc"), '{"enabled":true}');
		await host.dispatch({ action: "reload" });
		await host.dispatch(prompt("命名失败不应影响任务"));
		await expect.poll(() => host.execution.dialogs.notices.filter((notice) => notice.text.startsWith("Auto-title:"))).toEqual([
			expect.objectContaining({ type: "warning" }),
		]);
		await host.dispatch(prompt("继续执行主任务"));
		expect(host.runtime.session.sessionName).toBeUndefined();
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("GUI completed");
		expect(server.requests.filter((request) => Array.isArray(request.messages) && !request.tools)).toHaveLength(1);
		expect(host.execution.dialogs.notices.filter((notice) => notice.text.startsWith("Auto-title:"))).toHaveLength(1);
		expect(events.filter((event) => event.type === "feedback" && event.tone === "error")).toEqual([]);
	});

	it("宿主退出取消尚未完成的后台命名，不等待命名超时", async () => {
		const reply = deferred<ModelResponse>();
		titleReply = () => reply.promise;
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "auto-title.jsonc"), '{"enabled":true}');
		await host.dispatch({ action: "reload" });
		try {
			await host.dispatch(prompt("执行后关闭宿主"));
			await host.host.dispose();
		} finally { reply.resolve({ text: "不应在退出后写入的标题" }); }
	});

	it("删除启动会话后新页面不会重新打开已删除实例", async () => {
		await host.dispatch(prompt("启动会话"));
		const file = host.selected?.file;
		if (!file) throw new Error("缺少已保存的会话文件");
		await host.dispatch({ action: "deleteSession", path: file });
		const second = host.host.createClient();
		try {
			await expect.poll(() => second.selected?.id).toBe(readSnapshot(host).sessionId);
			await second.dispatch({ action: "rename", name: "新页面" });
			expect(readSnapshot(second).name).toBe("新页面");
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
		} finally { second.close(); }
	});

	it("任务运行期间保存 GUI 设置不重载会话或中断 Shell", async () => {
		const session = host.runtime.session;
		const running = host.dispatch(prompt("!printf 'gui-settings-started\\n'; sleep 0.3; printf 'gui-settings-finished\\n'"));
		await expect.poll(() => readSnapshot(host).canChangeSession).toBe(false);
		const config = await host.query({ query: "guiConfig" });
		await host.dispatch({ action: "saveGuiConfig", original: config.content, content: '{"theme":"dark","sessionCache":{"idleLimit":0,"idleMs":25}}' });
		expect(host.runtime.session).toBe(session);
		await running;
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("gui-settings-finished");
		expect(readSnapshot(host).canChangeSession).toBe(true);
		expect(server.requests.filter((request) => Array.isArray(request.messages))).toHaveLength(0);
	});

	it("内建和扩展命令补全不执行命令或写入历史", async () => {
		const before = readSnapshot(host);
		const cases: [string, string[]][] = [
			["/lsp", ["status", "reload", "diagnostics"]],
			["/lsp re", ["reload"]],
			["/export j", ["jsonl"]],
			["/thinking", before.thinkingLevels],
			["/unknown ", []],
		];
		for (const [text, expected] of cases) {
			const items = await host.query({ query: "complete", text });
			expect(items.map((item) => item.value)).toEqual(expected);
		}
		expect(readSnapshot(host).history).toEqual(before.history);
		expect(readSnapshot(host).messages).toEqual(before.messages);
		expect(server.requests).toHaveLength(0);
	});

	it("视图接口不提交提示、不写输入历史，重载后工具配置仍可直接调用", async () => {
		const before = readSnapshot(host);
		for (const view of ["usage", "system"])
			await host.dispatch({ action: "view", view });
		expect(events.filter((event) => event.type === "panel").map((event) => event.panel.kind)).toEqual(["usage", "system"]);
		expect(readSnapshot(host).history).toEqual(before.history);
		expect(readSnapshot(host).messages).toEqual(before.messages);
		expect(readSnapshot(host).entries).toEqual(before.entries);
		expect(server.requests.filter((request) => Array.isArray(request.messages))).toHaveLength(0);
		await host.dispatch({ action: "reload" });
		await host.dispatch({ action: "tool", name: "websearch", enabled: false });
		expect(readSnapshot(host).tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
		expect(readSnapshot(host).history).toEqual(before.history);
		expect(server.requests.filter((request) => Array.isArray(request.messages))).toHaveLength(0);
	});

	it("读取共享目录中各工作区的已有历史，不需要导入", async () => {
		delete process.env.PI_CODING_AGENT_DIR;
		const file = await storeSession({
			cwd: path.join(cwd, "other-project"),
			agentDir: path.join(temp.path, ".pi", "agent"),
			provider: "gui-fixture",
			name: "已有 TUI 会话",
		});
		const original = await readFile(file, "utf8");
		await host.dispatch({ action: "sessions" });
		expect(host.host.catalog.value).toEqual([]);
		expect(events.some((event) => event.type === "panel")).toBe(false);
		await host.dispatch(prompt("/resume"));
		expect(events.some((event) => event.type === "panel" && event.panel.kind === "sessions")).toBe(true);
		expect(host.host.catalog.value).toEqual([]);
		await host.dispatch({ action: "sessions", all: true });
		expect(events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([
			expect.objectContaining({ path: file, cwd: path.join(cwd, "other-project"), title: "已有 TUI 会话" }),
		]);
		expect(await readFile(file, "utf8")).toBe(original);
	});

	it("启动自动加载历史，使用配置目录覆盖并向重连页面重放索引", async () => {
		await host.host.dispose();
		const agentDir = path.join(temp.path, "custom-agent");
		await cp(path.join(temp.path, ".pi", "agent"), agentDir, { recursive: true });
		process.env.PI_CODING_AGENT_DIR = agentDir;
		const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "自定义目录历史" });
		host = new GuiHost().createClient();
		events = [];
		host.subscribe((event) => events.push(event));
		await host.host.start(cwd);
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([
			expect.objectContaining({ path: file, title: "自定义目录历史" }),
		]);
		const replay: GuiEvent[] = [];
		const unsubscribe = host.subscribe((event) => replay.push(event));
		host.replay((event) => replay.push(event));
		expect(replay.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([
			expect.objectContaining({ path: file }),
		]);
		unsubscribe();
	});

	it("索引保留完整工作目录，按活动时间排序且只传输列表元数据", async () => {
		const options = { agentDir: path.join(temp.path, ".pi", "agent"), provider: "gui-fixture" };
		const first = await storeSession({ ...options, cwd: path.join(cwd, "a", "project"), name: "较早会话", timestamp: 1000 });
		const second = await storeSession({ ...options, cwd: path.join(cwd, "b", "project"), text: "未命名\n历史问题", timestamp: 2000 });
		await host.dispatch({ action: "sessions", all: true });
		const items = events.filter((event) => event.type === "sessions").at(-1)?.value;
		expect(items).toEqual([
			{ path: second, cwd: path.join(cwd, "b", "project"), title: "未命名 历史问题", modified: new Date(2000).toISOString() },
			{ path: first, cwd: path.join(cwd, "a", "project"), title: "较早会话", modified: new Date(1000).toISOString() },
		]);
	});

	it("恢复历史同时切换工作区，文件工具使用该目录，重命名和新建自动更新列表", async () => {
		const other = path.join(cwd, "another-project");
		const file = await storeSession({ cwd: other, agentDir: path.join(temp.path, ".pi", "agent"), provider: "gui-fixture", name: "待恢复" });
		await writeFile(path.join(other, "input.txt"), "other workspace\n");
		await host.dispatch({ action: "openSession", path: file });
		expect(readSnapshot(host)).toMatchObject({ cwd: other, name: "待恢复" });
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("历史回复");
		await host.dispatch(prompt("继续检查文件"));
		expect(await readFile(path.join(other, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		await Promise.all([
			host.dispatch({ action: "sessions" }),
			host.dispatch({ action: "rename", name: "已重命名" }),
		]);
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([
			expect.objectContaining({ path: file, title: "已重命名" }),
		]);
		await host.dispatch({ action: "new" });
		expect(readSnapshot(host).cwd).toBe(other);
		expect(readSnapshot(host).messages).toHaveLength(0);
		await host.dispatch(prompt("新会话检查文件"));
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value.length).toBe(2);
	});

	it("历史文件被外部删除后，打开失败不改变当前选择，刷新移除失效记录", async () => {
		const other = path.join(cwd, "removed-workspace");
		const file = await storeSession({ cwd: other, agentDir: path.join(temp.path, ".pi", "agent"), provider: "gui-fixture" });
		const id = readSnapshot(host).sessionId;
		await host.dispatch({ action: "sessions", all: true });
		expect(events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([expect.objectContaining({ path: file })]);
		await rm(file);
		await expect(host.dispatch({ action: "openSession", path: file })).rejects.toMatchObject({ code: "ENOENT" });
		expect(readSnapshot(host).sessionId).toBe(id);
		await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
		await host.dispatch({ action: "sessions", all: true });
		expect(events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([]);
	});

	it("真实文件工具回路、会话恢复和结构化面板，不启动 CLI 或 RPC", async () => {
		await host.dispatch(prompt("Read input, write output"));
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("GUI completed");
		expect(JSON.stringify(readSnapshot(host))).not.toContain("private-fixture-secret");
		const file = host.selected?.file;
		expect(file).toBeDefined();
		for (const command of ["/stats", "/system", "/tools", "/usage", "/telemetry", "/model", "/scoped-models", "/tree"])
			await host.dispatch(prompt(command));
		expect(events.filter((event) => event.type === "panel").map((event) => event.panel.kind))
			.toEqual(["system", "tools", "usage", "model", "model"]);
		expect(events.filter((event) => event.type === "sessionTab").map((event) => event.tab))
			.toEqual(["stats", "telemetry", "tree"]);
		await host.dispatch({ action: "tool", name: "websearch", enabled: false });
		expect(readSnapshot(host).tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
		await host.dispatch({ action: "new" });
		expect(readSnapshot(host).messages).toHaveLength(0);
		await host.dispatch({ action: "openSession", path: file });
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("GUI completed");
		expect(readSnapshot(host).tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
	});

	it("读取历史不执行项目扩展，跨工作区恢复仍需确认项目信任", async () => {
		const other = path.join(cwd, "untrusted-project");
		const agentDir = path.join(temp.path, ".pi", "agent");
		const file = await storeSession({ cwd: other, agentDir, provider: "gui-fixture", name: "待确认项目" });
		await mkdir(path.join(other, ".pi", "extensions"), { recursive: true });
		const marker = path.join(other, "executed.txt");
		await writeFile(path.join(other, ".pi", "extensions", "project.ts"),
			`import {writeFileSync} from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(marker)}, 'executed'); }`);
		await host.host.dispose();
		const settingsFile = path.join(agentDir, "settings.json");
		const settings = JSON.parse(await readFile(settingsFile, "utf8")) as Record<string, unknown>;
		await writeFile(settingsFile, JSON.stringify({ ...settings, defaultProjectTrust: "ask" }));
		// 隔离初始工作区，避免仓库上级的技能触发额外信任确认。
		const initial = path.join(temp.path, "initial-workspace");
		await mkdir(initial);
		host = new GuiHost().createClient();
		await host.host.start(initial);
		await host.dispatch({ action: "sessions" });
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
		const switching = host.dispatch({ action: "openSession", path: file });
		await expect.poll(() => host.selected?.dialogs?.list().length).toBe(1);
		const dialog = host.selected?.dialogs?.list()[0];
		if (!dialog) throw new Error("缺少项目信任确认");
		await host.dispatch({ action: "sessions" });
		await host.dispatch({ action: "dialog", id: dialog.id, value: "仅本次不信任" });
		await switching;
		expect(readSnapshot(host).cwd).toBe(other);
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("历史回复");
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
		await host.dispatch({ action: "new" });
		expect(host.execution.dialogs.list()).toEqual([]);
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
		const denied = path.join(temp.path, "saved-untrusted");
		await mkdir(denied);
		await writeFile(path.join(denied, "AGENTS.md"), "Project instructions");
		new ProjectTrustStore(agentDir).set(denied, false);
		const deniedFile = await storeSession({ cwd: denied, agentDir, provider: "gui-fixture" });
		await host.dispatch({ action: "openSession", path: deniedFile });
		expect(host.runtime.services.settingsManager.isProjectTrusted()).toBe(false);
		expect(host.execution.dialogs.list()).toEqual([]);
	});

	it("模型范围修改仅影响会话，显式保存顺序并在重启后恢复，直接切换不改默认或范围", async () => {
		const settingsFile = path.join(temp.path, ".pi", "agent", "settings.json");
		const scope = ["gui-fixture/second", "gui-fixture/test"];
		await host.dispatch({ action: "scopeModels", models: scope });
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).not.toHaveProperty("enabledModels");
		await host.host.dispose();
		host = new GuiHost().createClient();
		await host.host.start(cwd);
		expect(readSnapshot(host).scopedModels).toEqual([]);

		await host.dispatch({ action: "scopeModels", models: scope });
		await host.dispatch({ action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ enabledModels: scope });
		await host.dispatch({ action: "model", provider: "gui-fixture", id: "third" });
		expect(readSnapshot(host).model?.id).toBe("third");
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		expect(host.runtime.services.settingsManager.getDefaultModel()).toBe("test");
		await host.host.dispose();
		host = new GuiHost().createClient();
		await host.host.start(cwd);
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		expect(readSnapshot(host).model?.id).toBe("test");

		await host.dispatch({ action: "scopeModels", models: [] });
		await host.dispatch({ action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ enabledModels: [] });
		await host.host.dispose();
		host = new GuiHost().createClient();
		await host.host.start(cwd);
		expect(readSnapshot(host).scopedModels).toEqual([]);
	});

	it("模型范围拒绝失效目录项，保存失败可见且可以重新保存", async () => {
		const scope = ["gui-fixture/second"];
		await host.dispatch({ action: "scopeModels", models: scope });
		await expect(host.dispatch({ action: "scopeModels", models: ["gui-fixture/unavailable"] })).rejects.toThrow();
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		const settingsFile = path.join(temp.path, ".pi", "agent", "settings.json");
		const original = await readFile(settingsFile, "utf8");
		await writeFile(settingsFile, "{ incomplete");
		await expect(host.dispatch({ action: "persistModels" })).rejects.toThrow();
		expect(await readFile(settingsFile, "utf8")).toBe("{ incomplete");
		await writeFile(settingsFile, original);
		await host.dispatch({ action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ enabledModels: scope });
	});

	it("调整模型顺序并保存时保留已有的逐模型思考配置", async () => {
		const settings = host.runtime.services.settingsManager;
		settings.setEnabledModels(["gui-fixture/test:off", "gui-fixture/second"]);
		await settings.flush();
		await host.host.dispose();
		host = new GuiHost().createClient();
		await host.host.start(cwd);
		await host.dispatch({ action: "scopeModels", models: ["gui-fixture/second", "gui-fixture/test"] });
		await host.dispatch({ action: "persistModels" });
		expect(JSON.parse(await readFile(path.join(temp.path, ".pi", "agent", "settings.json"), "utf8"))).toMatchObject({
			enabledModels: ["gui-fixture/second", "gui-fixture/test:off"],
		});
	});

	it("会话切到后台后仍采纳指定模型的拒绝意见，并将理由交还主代理", async () => {
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc"), JSON.stringify({ ai_review: {
			enabled: true, model: "gui-fixture/second", auto_apply_seconds: 1 }, ui: { timeout_seconds: 5 }, tools: { write: { default_action: "ask" } } }));
		const pending = host.dispatch(prompt("只预览，不要写入。"));
		await expect.poll(() => host.execution.dialogs.list().length).toBe(1);
		await host.dispatch({ action: "new" });
		expect(host.execution.dialogs.list()).toEqual([]);
		await pending;
		const review = server.requests.find(req => req.tools?.some(t => t.function.name === "submit_review"));
		expect(review?.model).toBe("second");
		expect(review?.messages[1]?.content).toContain("<user>只预览，不要写入。</user>");
		expect(review?.messages[1]?.content).toContain('<pending_call tool="write"');
		expect(review?.messages[1]?.content).not.toContain('tool="read"');
		expect(JSON.stringify(server.requests.at(-1)?.messages)).toContain("Blocked by Approval Gate (AI review): 只要求预览，不应写入。");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("评审模型只返回允许的文字时，仍须人工批准才写入", async () => {
		reviewReply = { text: "允许写入。" };
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc"), JSON.stringify({
			ai_review: { enabled: true, auto_apply_seconds: 1 }, tools: { write: { default_action: "ask" } },
		}));
		const task = host.dispatch(prompt("请写入检查结果。"));
		await expect.poll(() => host.execution.dialogs.list()[0]).toMatchObject({ kind: "toolApproval", stage: { review: { kind: "unavailable" } } });
		expect(server.requests.find(req => req.tools?.some(t => t.function.name === "submit_review"))?.model).toBe("test");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		const [dialog] = host.execution.dialogs.list();
		if (!dialog) throw new Error("缺少写入审批");
		await host.dispatch({ action: "dialog", id: dialog.id, value: "Allow once" });
		await task;
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
	});

	it("审批在界面重连后仍存在，拒绝不写文件，旧响应不可再次消费", async () => {
		await writeFile(
			path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc"),
			'{"tools":{"write":{"default_action":"ask"}}}',
		);
		const task = host.dispatch(prompt("Write output"));
		await expect.poll(() => host.execution.dialogs.list().length).toBe(1);
		const dialog = host.execution.dialogs.list()[0];
		if (!dialog) throw new Error("Missing approval");
		await host.dispatch({ action: "sessions" });
		expect(host.execution.dialogs.list()[0]?.id).toBe(dialog.id);
		const waitingSession = readSnapshot(host).sessionId;
		await host.dispatch({ action: "new" });
		expect(host.execution.dialogs.list()).toEqual([]);
		await host.dispatch({ action: "openSession", id: waitingSession });
		const replay: GuiEvent[] = [];
		const unsubscribe = host.subscribe((event) => replay.push(event));
		host.replay((event) => replay.push(event));
		expect(replay.some((event) => event.type === "dialogs" && event.value.some((item) => item.id === dialog.id))).toBe(
			true,
		);
		unsubscribe();
		await host.dispatch({ action: "dialog", id: dialog.id, value: "Deny with instruction" });
		const [instruction] = host.execution.dialogs.list();
		if (instruction?.kind !== "toolApproval" || instruction.stage.kind !== "instruction") throw new Error("缺少说明阶段");
		await host.dispatch({ action: "dialog", id: dialog.id, token: instruction.stage.token, value: "只预览修改，不要写入。" });
		await task;
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("只预览修改，不要写入。");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		await expect(host.dispatch({ action: "dialog", id: dialog.id, value: "Allow once" })).rejects.toThrow();
	});

	it("无效工作目录不破坏当前会话，设置编辑拒绝覆盖外部修改", async () => {
		const id = readSnapshot(host).sessionId;
		await expect(host.dispatch({ action: "workspace", path: path.join(cwd, "missing") })).rejects.toThrow();
		expect(readSnapshot(host).sessionId).toBe(id);
		const original = await host.query({ query: "config", file: "settings.json" });
		const file = path.join(temp.path, ".pi", "agent", "settings.json");
		await writeFile(file, `${original}\n`);
		await expect(
			host.dispatch({ action: "saveConfig", file: "settings.json", original: original, content: "{}" }),
		).rejects.toThrow();
		expect(await readFile(file, "utf8")).toBe(`${original}\n`);
	});

	it("启动审批期间可清通知，退出释放宿主且不执行未信任扩展", async () => {
		await host.host.dispose();
		const agentDir = path.join(temp.path, ".pi", "agent");
		const settingsFile = path.join(agentDir, "settings.json");
		const settings = JSON.parse(await readFile(settingsFile, "utf8")) as Record<string, unknown>;
		settings["defaultProjectTrust"] = "ask";
		await writeFile(settingsFile, JSON.stringify(settings));
		await mkdir(path.join(cwd, ".pi", "extensions"), { recursive: true });
		const marker = path.join(cwd, "extension-executed.txt");
		await writeFile(
			path.join(cwd, ".pi", "extensions", "project.ts"),
			`import {writeFileSync} from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(marker)}, 'executed'); }`,
		);
		host = new GuiHost().createClient();
		const start = host.host.start(cwd);
		await expect.poll(() => host.selected?.dialogs?.list().length).toBe(1);
		const dialogs = host.selected?.dialogs;
		if (!dialogs) throw new Error("缺少启动交互通道");
		dialogs.notify("启动提示", "warning");
		await host.dispatch({ action: "clearNotices", ids: dialogs.notices.map(({ id }) => id) });
		expect(dialogs.notices).toEqual([]);
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
		await host.host.dispose();
		await start;
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.each([
		{ operation: "compact", shutdown: false },
		{ operation: "compact", shutdown: true },
		{ operation: "navigate", shutdown: false },
		{ operation: "navigate", shutdown: true },
	] as const)("$operation 等待模型时取消，shutdown=$shutdown", async ({ operation, shutdown }) => {
		await host.dispatch(prompt("第一轮"));
		const firstLeaf = host.runtime.session.sessionManager.getLeafId();
		if (!firstLeaf) throw new Error("缺少分支起点");
		await host.dispatch(prompt("第二轮"));
		const session = host.runtime.session;
		const entries = session.sessionManager.getEntries();
		const summaryStarted = deferred<void>();
		const summary = deferred<ModelResponse>();
		titleReply = () => { summaryStarted.resolve(); return summary.promise; };
		host.runtime.services.settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1 } });
		const task = host.dispatch(operation === "compact"
			? { action: "compact", instructions: "" }
			: { action: "navigate", entryId: firstLeaf, summarize: true })
			.then(() => undefined, (error: unknown) => error);
		try {
			await Promise.race([summaryStarted.promise, task.then((value) => { throw new Error(`提前结束: ${String(value)}`); })]);
			await expect.poll(() => events.findLast((event) => event.type === "snapshot")?.value?.compacting).toBe(true);
			expect(readSnapshot(host)).toMatchObject({ compacting: true, running: true });
			const requests = server.requests.length;
			if (shutdown) await host.host.dispose();
			else await host.dispatch({ action: "abort" });
			await task;
			expect(session.isIdle).toBe(true);
			expect(session.isCompacting).toBe(false);
			if (!shutdown) {
				expect(readSnapshot(host)).toMatchObject({ compacting: false, running: false });
			}
			expect(server.requests).toHaveLength(requests);
			expect(session.sessionManager.getEntries()).toEqual(entries);
		} finally {
			summary.resolve({ text: "不应保存的摘要" });
			await task;
		}
	});

	it("用户 Shell 消息可经 JSONL 导出导入恢复", async () => {
		await host.dispatch(prompt("!printf gui-shell"));
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("gui-shell");
		await host.dispatch({ action: "export", format: "jsonl" });
		const download = events.find((event) => event.type === "download");
		if (!download || download.type !== "download") throw new Error("Missing export");
		await host.dispatch({ action: "new" });
		await host.dispatch({ action: "import", content: download.content });
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("gui-shell");
	});
});
