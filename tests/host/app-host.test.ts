import "../harness/tools/approval/fixture.ts";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../src/harness/config/loader.ts";
import type { ToolPreferences } from "../../src/harness/tools/defaults/types.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { appendPiReplacement } from "../helpers/session-manager.ts";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { ProjectTrustStore } from "../../src/harness/workspace/trust/store.ts";
import { createCanvas } from "@napi-rs/canvas";
import { readDialogs, readSnapshot, replayEvents } from "./read-snapshot.ts";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserHistoryStore } from "../../src/host/interaction/input-history.ts";
import { AppHost } from "../../src/host/app-host.ts";
import type { AppClient } from "../../src/host/client.ts";
import type { HostEvent } from "../../src/protocol/events.ts";
import { startModelServer, type ModelResponse, type ModelRequest } from "../helpers/model-server.ts";
import { deferred } from "../helpers/async.ts";
import { prompt, storeSession } from "../helpers/session-fixture.ts";
import { assistant } from "../helpers/transcript-fixtures.ts";
import { locateTranscript } from "../../src/client/chat/locate.ts";
import { historyDeletionTests } from "./catalog/deletion-cases.ts";
import { sidebarTests } from "./catalog/sidebar-cases.ts";
import { sshWorkspaceTests } from "./workspace/ssh-cases.ts";
import { workspaceQueryTests } from "./workspace/query-cases.ts";
import { queueTests } from "./sessions/queue-cases.ts";
import { compactionTests } from "./sessions/compaction-cases.ts";
import { multiSessionTests } from "./sessions/multi-session-cases.ts";
import { newSessionTests } from "./sessions/new-session-cases.ts";
import { recoveryTests } from "./sessions/recovery-cases.ts";
import { settingsTests } from "./sessions/settings-cases.ts";
import { notificationTests } from "./sessions/notification-cases.ts";
import { loginTests } from "./sessions/login-cases.ts";
import { usageCreditTests } from "./sessions/usage-credit-cases.ts";
import { autoTitleTests } from "./sessions/auto-title-cases.ts";
import { preserveEnv, setTestHome, useTempDir } from "../helpers/lifecycle.ts";
import { dispatchCurrent, queryCurrent } from "./current-session.ts";

const temp = useTempDir("opi-host-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "TMPDIR", "TEMP", "TMP");
let host: AppClient;
let server: Awaited<ReturnType<typeof startModelServer>>;
let cwd: string;
let events: HostEvent[];
let titleReply: () => ModelResponse | Promise<ModelResponse>;
let reviewReply: ModelResponse;
let firstTool: ModelResponse | Promise<ModelResponse>;
let chatRequests: ModelRequest[];

beforeEach(async () => {
	setTestHome(temp.path);
	// 工作区写入应进入审批，父子进程的临时目录都与工作区分开。
	cwd = path.join(temp.path, "workspace");
	const tmp = path.join(temp.path, "tmp");
	await mkdir(tmp);
	process.env.TMPDIR = process.env.TEMP = process.env.TMP = tmp;
	const agentDir = path.join(temp.path, ".pi", "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	await mkdir(path.join(agentDir, "configs"), { recursive: true });
	await mkdir(cwd, { recursive: true });
	titleReply = () => ({ text: "检查文件并写入结果" });
	reviewReply = { tool: "submit_review", args: { decision: "deny", reason: "只要求预览，不应写入。" } };
	firstTool = { tool: "read", args: { path: "input.txt" } };
	chatRequests = [];
	server = await startModelServer((request) => {
		// token 计数探测不含 messages，不能当作标题或压缩请求。
		if (!Array.isArray(request.messages)) return { text: "" };
		chatRequests.push(request);
		if (!request.tools) return titleReply();
		if (request.tools.some(tool => tool.function.name === "submit_review")) return reviewReply;
		const lastUser = request.messages.findLastIndex((message) => message.role === "user");
		const tools = request.messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
		if (JSON.stringify(request.messages[lastUser]?.content)?.includes("委派文件写入任务"))
			return tools ? { text: "委派完成" } : { tool: "subagent", args: { profile: "worker", task: "读取 input.txt 并写入 output.txt" } };
		if (tools === 0) return firstTool;
		if (tools === 1) return { tool: "write", args: { path: "output.txt", content: "GUI SDK result\n" } };
		return { text: "GUI completed" };
	});
	await writeFile(path.join(cwd, "input.txt"), "input\n");
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "gui-fixture", default_model: "test", default_thinking_level: "off", retry: { enabled: false } },
		session: { compaction: { enabled: false }, images: { block_images: false } },
		tools: {},
	});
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
						reasoning: id === "third",
						...(id === "third" && { compat: { supportsReasoningEffort: true }, thinkingLevelMap: { off: null, minimal: null } }),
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
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false,"model":null}');
	host = new AppHost().createClient();
	events = [];
	host.subscribe((event) => events.push(event));
	await host.host.start(cwd);
});
afterEach(async () => {
	await host?.host.dispose();
	await server?.close();
});

historyDeletionTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), events }));
sidebarTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), events }));
workspaceQueryTests(() => ({ host, cwd }));
sshWorkspaceTests(() => ({ host, cwd }));
queueTests(() => ({ host, agentDir: path.join(temp.path, ".pi", "agent") }));
compactionTests(() => ({ host, cwd, requests: chatRequests, setSummaryReply: (reply) => { titleReply = reply; } }));
multiSessionTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), setFirstTool: (reply) => { firstTool = reply; } }));
newSessionTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent") }));
recoveryTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), events }));
settingsTests(() => ({ host, agentDir: path.join(temp.path, ".pi", "agent") }));
notificationTests(() => ({ host, agentDir: path.join(temp.path, ".pi", "agent") }));
loginTests(() => ({ host, events }));
usageCreditTests(() => ({ host, events }));
autoTitleTests(() => ({ host, cwd, agentDir: path.join(temp.path, ".pi", "agent"), requests: chatRequests, setReply: (reply) => { titleReply = reply; } }));

describe("会话宿主", () => {
	it("统计未完成时切换到遥测，立即更新遥测且丢弃迟到的统计", async () => {
		const session = host.selected?.interactive?.runtime.session;
		if (!session) throw new Error("缺少当前会话");
		const prompt = deferred<string>();
		const read = vi.spyOn(session, "readSystemPrompt").mockReturnValueOnce(prompt.promise);
		try {
			await host.dispatch({ action: "observe", visible: true, report: "sessionStats" }, null);
			await expect.poll(() => read).toHaveBeenCalled();
			await host.dispatch({ action: "observe", visible: true, report: "telemetry" }, null);
			await expect.poll(() => events.some(event => event.type === "telemetry")).toBe(true);
		} finally { prompt.resolve("旧统计"); }
		await host.dispatch({ action: "observe", visible: true, report: "sessionStats" }, null);
		await expect.poll(() => events.filter(event => event.type === "sessionStats").length).toBe(1);
	});

	it("恢复会话时累计显示后台用量与费用来源", async () => {
		expect(readSnapshot(host).stats).toEqual({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 });
		const usage = assistant([]).usage;
		usage.cost.total = 0.25;
		usage.cost.totalFromProvider = true;
		const manager = SessionManager.create(cwd);
		const reply = assistant([{ type: "text", text: "历史回复" }], "stop");
		reply.usage.cost.totalFromProvider = true;
		manager.appendMessage(reply);
		manager.appendUsage("cache_warm", "test", "test", usage);
		const file = manager.getSessionFile();
		await host.dispatch({ action: "openSession", path: file }, null);
		expect(readSnapshot(host).stats).toMatchObject({ totalObservedTokens: 4, costUsd: 0.25, costFromProvider: true, latestHitRate: 0 });
	});
	it("认证能力区分仅 OAuth、仅 API Key 和两者兼有的 provider", () => {
		expect(readSnapshot(host).providers).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: "openai-codex", apiKey: false, oauth: true }),
			expect.objectContaining({ id: "gui-fixture", apiKey: true, oauth: false }),
			expect.objectContaining({ id: "anthropic", apiKey: true, oauth: true }),
		]));
	});
	const tools = readDefaultJsoncConfigSync<ToolPreferences>(CONFIG_DEFINITIONS.tools);
	const defaultTools = tools.default_tools.filter(name => name !== "tool_search");
	it.each([
		{ defaults: undefined, expected: defaultTools },
		{ defaults: [], expected: [] },
		{ defaults: ["read"], expected: ["read"] },
	])("初始工具集合尊重 opi 默认和显式配置：$defaults", async ({ defaults, expected }) => {
		const file = path.join(temp.path, ".pi", "agent", "configs/tools.jsonc");
		const settings = JSON.parse(await readFile(file, "utf8"));
		await writeFile(file, JSON.stringify({ ...settings, ...(defaults === undefined ? {} : { default_tools: defaults }) }));
		await dispatchCurrent(host, { action: "new" });
		expect(readSnapshot(host).modelTools.toSorted()).toEqual(expected.toSorted());
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...settings, ...(defaults === undefined ? {} : { default_tools: defaults }) });
	});
	it("重载保留工具选择，命令目录只提供业务命令和资源", async () => {
		const leaf = readSnapshot(host).leafId;
		if (!leaf) throw new Error("缺少初始叶节点");
		await dispatchCurrent(host, { action: "tool", name: "read", enabled: false });
		await dispatchCurrent(host, { action: "navigate", entryId: leaf, summarize: false });
		for (const reload of [false, true]) {
			if (reload) await dispatchCurrent(host, { action: "reload" });
			expect(readSnapshot(host).modelTools).not.toContain("read");
			const names = readSnapshot(host).commands.map(item => item.name);
			expect(names).toEqual(expect.arrayContaining(["compact", "prune", "skill", "agents", "approval-check", "lsp", "presence", "mcp"]));
			for (const name of ["new", "tools", "stats", "telemetry", "help", "model", "usage", "codex-speed", "export", "quit"]) expect(names).not.toContain(name);
		}
		expect(chatRequests).toEqual([]);
	});
	it("输入历史去重并提升到最新，斜杠命令不记录，重载后保持一致", async () => {
		await dispatchCurrent(host, prompt("first"));
		await dispatchCurrent(host, prompt("second"));
		await dispatchCurrent(host, prompt(" first "));
		expect(readSnapshot(host).inputHistory).toEqual(["second", "first"]);
		await dispatchCurrent(host, prompt("/skill"));
		expect(readSnapshot(host).inputHistory).toEqual(["second", "first"]);
		await dispatchCurrent(host, { action: "reload" });
		expect(readSnapshot(host).inputHistory).toEqual(["second", "first"]);
	});
	it("输入历史读取失败时仍打开会话并保留聊天记录", async () => {
		const file = await storeSession({ cwd, agentDir: path.join(temp.path, ".pi", "agent"), provider: "gui-fixture" });
		const load = vi.spyOn(UserHistoryStore.prototype, "load").mockRejectedValueOnce(new Error("无法读取历史文件"));
		try {
			await host.dispatch({ action: "openSession", path: file }, null);
			const snapshot = readSnapshot(host);
			expect(snapshot.inputHistory).toEqual([]);
			expect(JSON.stringify(snapshot.messages)).toContain("历史问题");
			expect(events.findLast(event => event.type === "notices")?.value).toContainEqual(expect.objectContaining({
				type: "warning", text: "输入历史不可用: 无法读取历史文件", anchor: snapshot.messages.length,
			}));
		} finally { load.mockRestore(); }
	});
	it("文本附件按原生格式前置，正文引用不展开，模型和历史保留原文", async () => {
		const text = "检查 @input.txt";
		const content = "@missing.txt\n# 标题\n$x$\n<script>内容</script>";
		await dispatchCurrent(host, { ...prompt(text), files: [{ name: "notes.md", text: content }] });
		const expected = `<file name="notes.md">\n${content}\n</file>\n检查 @input.txt`;
		expect(chatRequests.find((request) => request.tools)?.messages.find((message) => message.role === "user")?.content).toEqual([{ type: "text", text: expected }]);
		const user = readSnapshot(host).messages.find((message) => message.role === "user");
		expect(user?.content).toEqual([{ type: "text", text: expected }]);
		expect(readSnapshot(host).inputHistory).toEqual([text]);
		await dispatchCurrent(host, { action: "reload" });
		expect(readSnapshot(host).messages.find((message) => message.role === "user")).toEqual(user);
		expect(readSnapshot(host).inputHistory).toEqual([text]);
	});
	it.each([
		{ text: "检查图片", imageCount: undefined, expected: "检查图片" },
		{ text: "", imageCount: undefined, expected: "" },
		{ text: "检查图片", imageCount: 1, expected: "检查图片" },
		{ text: "检查图片", imageCount: 3, expected: "[Image: primary only, 3 images total.]\n检查图片" },
	])("图片附件不添加文件标签，保留图片和 HEIC 提示：$imageCount / $text", async ({ text, imageCount, expected }) => {
		const data = createCanvas(1, 1).toBuffer("image/png").toString("base64");
		await dispatchCurrent(host, { ...prompt(text), images: [{ data, mimeType: "image/png", ...(imageCount !== undefined && { imageCount }) }] });
		expect(chatRequests.find((request) => request.tools)?.messages.find((message) => message.role === "user")?.content).toEqual([
			...(expected ? [{ type: "text", text: expected }] : []),
			{ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } },
		]);
		await dispatchCurrent(host, { action: "reload" });
		const user = readSnapshot(host).messages.find(message => message.role === "user");
		const image = Array.isArray(user?.content) && user.content.find(block => block.type === "image");
		if (!image) throw new Error("缺少历史图片");
		expect(await queryCurrent(host, { query: "image", id: image.imageId })).toBe(data);
	});
	it.each(["!printf command", "/compact\n保留问题", "/lsp status", "/skill:missing 检查"])("添加文本附件后执行命令会拒绝且不产生副作用：%s", async (text) => {
		const before = readSnapshot(host);
		await expect(dispatchCurrent(host, { ...prompt(text), files: [{ name: "notes.txt", text: "附件原文" }] }))
			.rejects.toThrow("命令不支持附件，请移除附件后再执行。");
		const after = readSnapshot(host);
		expect(after.name).toBe(before.name);
		expect(after.messages).toEqual(before.messages);
		expect(after.inputHistory).toEqual(before.inputHistory);
		expect(chatRequests).toEqual([]);
	});
	it("携带图片的提示词模板在展开前被拒绝", async () => {
		const directory = path.join(temp.path, ".pi", "agent", "prompts");
		await mkdir(directory, { recursive: true });
		await writeFile(path.join(directory, "attachment-template.md"), "请审查：$ARGUMENTS");
		await dispatchCurrent(host, { action: "reload" });
		const before = readSnapshot(host);
		const data = createCanvas(1, 1).toBuffer("image/png").toString("base64");
		await expect(dispatchCurrent(host, { ...prompt("/attachment-template 检查"), images: [{ mimeType: "image/png", data }] }))
			.rejects.toThrow("命令不支持附件，请移除附件后再执行。");
		expect(readSnapshot(host).messages).toEqual(before.messages);
		expect(readSnapshot(host).inputHistory).toEqual(before.inputHistory);
		expect(chatRequests).toEqual([]);
	});
	it("没有命名预设时仍可启用通用委派，选择器与实际声明一致", async () => {
		const subagent = () => readSnapshot(host).tools.find((tool) => tool.name === "subagent");
		expect(subagent()).toMatchObject({ available: true, enabled: false });
		expect(readSnapshot(host).modelTools).not.toContain("subagent");
		await dispatchCurrent(host, { action: "tool", name: "subagent", enabled: true });
		expect(subagent()).toMatchObject({ available: true, enabled: true });
		expect(readSnapshot(host).modelTools).toContain("subagent");
		await dispatchCurrent(host, { action: "toolPreset", preset: "vanilla" });
		expect(subagent()).toMatchObject({ available: true, enabled: false });
		expect(readSnapshot(host).modelTools).not.toContain("subagent");
	});
	it("上下文删除和替换不改写界面历史，重载后仍能定位原始消息", async () => {
		const manager = SessionManager.create(cwd);
		const userId = manager.appendMessage({ role: "user", content: "原始问题", timestamp: 1 }).id;
		const replyId = manager.appendMessage(assistant([{ type: "text", text: "废弃尝试" }], "error")).id;
		manager.appendContextEdits([{ targetId: replyId, replacement: null }]);
		appendPiReplacement(manager, userId, "模型实际问题");
		const file = manager.getSessionFile();
		await host.dispatch({ action: "openSession", path: file }, null);
		const check = () => {
			const snapshot = readSnapshot(host);
			expect(snapshot.messages).toContainEqual(expect.objectContaining({ role: "user", content: "原始问题" }));
			expect(JSON.stringify(snapshot.messages)).toContain("废弃尝试");
			expect(JSON.stringify(snapshot.messages)).not.toContain("模型实际问题");
			expect(locateTranscript(snapshot, replyId)).toMatchObject({ preview: false, entryIds: [userId, replyId] });
		};
		check();
		await dispatchCurrent(host, { action: "reload" });
		check();
	});

	it("主任务结束后生成标题仍更新共享宿主快照与会话列表", async () => {
		const reply = deferred<ModelResponse>();
		titleReply = () => reply.promise;
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "auto-title.jsonc"), '{"enabled":true,"model":null}');
		await dispatchCurrent(host, { action: "reload" });
		await dispatchCurrent(host, prompt("检查 input.txt 并写入 output.txt"));
		expect(readSnapshot(host).name).toBe("未命名会话");
		reply.resolve({ text: "检查文件并写入结果" });
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value).toContainEqual(
			expect.objectContaining({ path: host.selected?.file, title: "检查文件并写入结果" }),
		);
		await expect.poll(() => events.filter((event) => event.type === "snapshot").at(-1)?.value?.name).toBe("检查文件并写入结果");
	});

	it("后台命名失败只通知一次，主会话仍可继续且不重复命名", async () => {
		titleReply = () => ({ text: "" });
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "auto-title.jsonc"), '{"enabled":true,"model":null}');
		await dispatchCurrent(host, { action: "reload" });
		await dispatchCurrent(host, prompt("命名失败不应影响任务"));
		await expect.poll(() => (events.findLast(event => event.type === "notices")?.value ?? []).filter((notice) => notice.text.startsWith("Auto-title:"))).toEqual([
			expect.objectContaining({ type: "warning" }),
		]);
		await dispatchCurrent(host, prompt("继续执行主任务"));
		expect(readSnapshot(host).name).toBe("未命名会话");
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("GUI completed");
		expect(chatRequests.filter((request) => !request.tools)).toHaveLength(1);
		expect((events.findLast(event => event.type === "notices")?.value ?? []).filter((notice) => notice.text.startsWith("Auto-title:"))).toHaveLength(1);
		expect(events.filter((event) => event.type === "feedback" && event.tone === "error")).toEqual([]);
	});

	it("宿主退出取消尚未完成的后台命名，不等待命名超时", async () => {
		const reply = deferred<ModelResponse>();
		titleReply = () => reply.promise;
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "auto-title.jsonc"), '{"enabled":true,"model":null}');
		await dispatchCurrent(host, { action: "reload" });
		try {
			await dispatchCurrent(host, prompt("执行后关闭宿主"));
			await host.host.dispose();
		} finally { reply.resolve({ text: "不应在退出后写入的标题" }); }
	});

	it("删除启动会话后新页面不会重新打开已删除实例", async () => {
		await dispatchCurrent(host, prompt("启动会话"));
		const file = host.selected?.file;
		if (!file) throw new Error("缺少已保存的会话文件");
		await host.dispatch({ action: "deleteSession", path: file }, null);
		const second = host.host.createClient();
		try {
			await expect.poll(() => second.selected?.id).toBe(readSnapshot(host).sessionId);
			await dispatchCurrent(second, { action: "rename", name: "新页面" });
			expect(readSnapshot(second).name).toBe("新页面");
			await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
		} finally { second.close(); }
	});

	it("任务运行期间保存 GUI 设置不重载会话或中断 Shell", async () => {
		const running = dispatchCurrent(host, prompt("!printf 'gui-settings-started\\n'; sleep 0.3; printf 'gui-settings-finished\\n'"));
		await expect.poll(() => readSnapshot(host).canChangeSession).toBe(false);
		const config = await host.query({ query: "guiConfig" }, null);
		await host.dispatch({ action: "saveGuiConfig", original: config.content, content: '{"theme":"dark","session_cache":{"idle_limit":0,"idle_seconds":0.025}}' }, null);
		await running;
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("gui-settings-finished");
		expect(readSnapshot(host).canChangeSession).toBe(true);
		expect(chatRequests).toHaveLength(0);
	});

	it("业务命令补全不执行命令或写入历史", async () => {
		const before = readSnapshot(host);
		const cases: [string, string[]][] = [
			["/lsp", ["status", "reload", "diagnostics"]],
			["/lsp re", ["reload"]],
			["/export j", []],
			["/thinking", []],
			["/unknown ", []],
		];
		for (const [text, expected] of cases) {
			const items = await queryCurrent(host, { query: "complete", text });
			expect(items.map((item) => item.value)).toEqual(expected);
		}
		expect(readSnapshot(host).inputHistory).toEqual(before.inputHistory);
		expect(readSnapshot(host).messages).toEqual(before.messages);
		expect(chatRequests).toHaveLength(0);
	});

	it("视图接口不提交提示、不写输入历史，重载后工具配置仍可直接调用", async () => {
		const before = readSnapshot(host);
		for (const view of ["usage", "system"] as const)
			await dispatchCurrent(host, { action: "view", view });
		expect(events.filter((event) => event.type === "panel").map((event) => event.panel.kind)).toEqual(["usage", "system"]);
		expect(readSnapshot(host).inputHistory).toEqual(before.inputHistory);
		expect(readSnapshot(host).messages).toEqual(before.messages);
		expect(readSnapshot(host).entries).toEqual(before.entries);
		expect(chatRequests).toHaveLength(0);
		await dispatchCurrent(host, { action: "reload" });
		await dispatchCurrent(host, { action: "tool", name: "websearch", enabled: false });
		expect(readSnapshot(host).tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
		expect(readSnapshot(host).inputHistory).toEqual(before.inputHistory);
		expect(chatRequests).toHaveLength(0);
	});

	it("切换工作区后读取共享目录的已有历史，不需要导入", async () => {
		delete process.env.PI_CODING_AGENT_DIR;
		const file = await storeSession({
			cwd: path.join(cwd, "other-project"),
			agentDir: path.join(temp.path, ".pi", "agent"),
			provider: "gui-fixture",
			name: "已有会话",
		});
		const original = await readFile(file, "utf8");
		await host.dispatch({ action: "sessions" }, null);
		expect(host.host.catalog.value).toEqual([]);
		expect(events.some((event) => event.type === "panel")).toBe(false);
		await dispatchCurrent(host, { action: "workspace", path: path.join(cwd, "other-project") });
		await host.dispatch({ action: "sessions" }, null);
		expect(events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([
			expect.objectContaining({ path: file, cwd: path.join(cwd, "other-project"), title: "已有会话" }),
		]);
		expect(await readFile(file, "utf8")).toBe(original);
	});

	it("启动自动加载历史，使用配置目录覆盖并向重连页面重放索引", async () => {
		await host.host.dispose();
		const agentDir = path.join(temp.path, "custom-agent");
		await cp(path.join(temp.path, ".pi", "agent"), agentDir, { recursive: true });
		process.env.PI_CODING_AGENT_DIR = agentDir;
		const file = await storeSession({ cwd, agentDir, provider: "gui-fixture", name: "自定义目录历史" });
		host = new AppHost().createClient();
		events = [];
		host.subscribe((event) => events.push(event));
		await host.host.start(cwd);
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([
			expect.objectContaining({ path: file, title: "自定义目录历史" }),
		]);
		expect(replayEvents(host).find(event => event.type === "sessions")?.value).toEqual([
			expect.objectContaining({ path: file }),
		]);
	});

	it("索引保留完整工作目录，按活动时间排序且只传输列表元数据", async () => {
		const options = { agentDir: path.join(temp.path, ".pi", "agent"), provider: "gui-fixture" };
		const first = await storeSession({ ...options, cwd: path.join(cwd, "a", "project"), name: "较早会话", timestamp: 1000 });
		const second = await storeSession({ ...options, cwd: path.join(cwd, "b", "project"), text: "未命名\n历史问题", timestamp: 2000 });
		const other = host.host.createClient();
		await host.dispatch({ action: "openSession", path: first }, null);
		await other.dispatch({ action: "openSession", path: second }, null);
		await host.dispatch({ action: "sessions" }, null);
		other.close();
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
		await host.dispatch({ action: "openSession", path: file }, null);
		expect(readSnapshot(host)).toMatchObject({ cwd: other, name: "待恢复" });
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("历史回复");
		await dispatchCurrent(host, prompt("继续检查文件"));
		expect(await readFile(path.join(other, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		await Promise.all([
			host.dispatch({ action: "sessions" }, null),
			dispatchCurrent(host, { action: "rename", name: "已重命名" }),
		]);
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([
			expect.objectContaining({ path: file, title: "已重命名" }),
		]);
		await dispatchCurrent(host, { action: "new" });
		expect(readSnapshot(host).cwd).toBe(other);
		expect(readSnapshot(host).messages).toHaveLength(0);
		await dispatchCurrent(host, prompt("新会话检查文件"));
		await expect.poll(() => events.filter((event) => event.type === "sessions").at(-1)?.value.length).toBe(2);
	});

	it("历史文件被外部删除后，打开失败不改变当前选择，刷新移除失效记录", async () => {
		const file = await storeSession({ cwd, agentDir: path.join(temp.path, ".pi", "agent"), provider: "gui-fixture" });
		const id = readSnapshot(host).sessionId;
		await host.dispatch({ action: "sessions" }, null);
		expect(events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([expect.objectContaining({ path: file })]);
		await rm(file);
		await expect(host.dispatch({ action: "openSession", path: file }, null)).rejects.toMatchObject({ code: "ENOENT" });
		expect(readSnapshot(host).sessionId).toBe(id);
		await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
		await host.dispatch({ action: "sessions" }, null);
		expect(events.filter((event) => event.type === "sessions").at(-1)?.value).toEqual([]);
	});

	it("缓存未命中按重载后的阈值发送 Toast，分支摘要单独计费并重置缓存基线", async () => {
		const feedback = () => events.filter(event => event.type === "feedback").map(event => event.message);
		const original = '{"cache_misses":false}';
		await host.dispatch({ action: "saveModuleConfig", id: "notices", original: null, content: original }, null);
		await dispatchCurrent(host, { action: "reload" });
		const usage = { prompt_tokens: 800, completion_tokens: 10, total_tokens: 810 };
		const cached = { ...usage, prompt_tokens_details: { cached_tokens: 600 } };
		firstTool = { text: "已缓存", usage: cached };
		await dispatchCurrent(host, prompt("第一轮"));
		const leaf = readSnapshot(host).leafId;
		if (!leaf) throw new Error("缺少分支起点");
		firstTool = { text: "重新计费", usage };
		await dispatchCurrent(host, prompt("提示关闭"));
		expect(feedback()).toEqual([]);
		const content = JSON.stringify({ cache_misses: true, compaction_costs: true,
			thresholds: { cache_miss_noise_tokens: 100, cache_miss_tokens: 800 } });
		await host.dispatch({ action: "saveModuleConfig", id: "notices", original, content }, null);
		await dispatchCurrent(host, { action: "reload" });
		await dispatchCurrent(host, prompt("再次未命中"));
		expect(feedback()).toEqual(["缓存未命中，800 token 重新计费"]);
		titleReply = () => ({ text: "分支摘要", usage });
		await dispatchCurrent(host, { action: "navigate", entryId: leaf, summarize: true });
		await dispatchCurrent(host, prompt("新分支首轮"));
		expect(feedback()).toEqual(["缓存未命中，800 token 重新计费", "分支摘要计费 810 token"]);
	});

	it("保温后按实际响应模型判断切换，按配置模型估价，压缩后重置基线", async () => {
		const agent = path.join(temp.path, ".pi", "agent");
		await writeConfigs(agent, { notices: { cache_misses: true, cache_warming: true, compaction_costs: true,
			thresholds: { cache_miss_cost_usd: 0.005, display_cost_usd: 0.001 } } });
		await writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: {
			"gui-fixture": { api: "openai-completions", apiKey: "fixture", baseUrl: server.url,
				models: [{ id: "configured", cost: { input: 5, cacheWrite: 5, cacheRead: 2, output: 5 } }] },
		} }));
		const manager = SessionManager.create(cwd);
		manager.appendMessage({ role: "user", content: "第一轮", timestamp: Date.now() });
		const reply = assistant([{ type: "text", text: "已处理" }], "stop");
		manager.appendMessage({ ...reply, provider: "gui-fixture", model: "configured", responseModel: "test" });
		manager.appendUsage("cache_warm", "gui-fixture", "test", { ...reply.usage, input: 2000, totalTokens: 2001 });
		const file = manager.getSessionFile();
		await host.dispatch({ action: "openSession", path: file }, null);
		const feedback = () => events.filter(event => event.type === "feedback").map(event => event.message);
		expect(feedback()).toEqual([]);
		await dispatchCurrent(host, { action: "settings", changes: { "compaction.keep_recent_tokens": 1 } });
		firstTool = { text: "继续", usage: { prompt_tokens: 3000, completion_tokens: 1, total_tokens: 3001 } };
		await dispatchCurrent(host, prompt("第二轮"));
		await dispatchCurrent(host, prompt("同一响应模型"));
		titleReply = () => ({ text: "压缩摘要", usage: { prompt_tokens: 390, completion_tokens: 10, total_tokens: 400 } });
		await dispatchCurrent(host, { action: "compact", instructions: "" });
		await dispatchCurrent(host, prompt("压缩后继续"));
		expect(feedback()).toEqual([
			"缓存未命中，2,000 token 重新计费，预计多付 $0.006",
			"缓存未命中，3,000 token 重新计费，预计多付 $0.009",
			"上下文压缩计费 800 token，约 $0.004",
		]);
	});

	it.each([false, true])("后台保温保留适配器预算，普通聊天不发送上限，显式删除上限=%s", async drop => {
		const file = path.join(temp.path, ".pi", "agent", "models.json");
		await writeConfigs(path.dirname(file), { session: { cache_warming: "idle", compaction: { enabled: false } }, notices: { cache_warming: true } });
		await writeFile(file, JSON.stringify({ providers: { "gui-fixture": { api: "openai-completions", apiKey: "fixture", baseUrl: server.url,
			modelOverrides: drop ? { test: { dropParams: ["max_completion_tokens"] } } : {},
			models: [{ id: "test", promptCache: { short: 11, long: 11 }, cost: { input: 5, cacheWrite: 5, cacheRead: 0.1, output: 5 } }] } } }));
		firstTool = { text: "done", usage: { prompt_tokens: 1000000, completion_tokens: 1, total_tokens: 1000001 } };
		await dispatchCurrent(host, { action: "reload" });
		await host.dispatch({ action: "observe", visible: true, report: "sessionStats" }, null);
		await dispatchCurrent(host, prompt("warm this prefix"));
		expect(chatRequests[0]).not.toHaveProperty("max_completion_tokens");
		const stats = () => events.findLast(event => event.type === "sessionStats")?.value;
		await expect.poll(stats, { timeout: 3000 }).toMatchObject({
			session: { sessionId: readSnapshot(host).sessionId, sessionFile: host.selected?.file, totalMessages: expect.any(Number) },
			warming: { mode: "idle", state: "scheduled", nextWarmAt: expect.any(Number), decision: { action: "warm" } },
		});
		if (drop) {
			await expect.poll(() => host.selected?.interactive?.runtime.session.cacheWarmingStatus?.reason, { timeout: 5000 }).toBe("cache warming output limit disabled by dropParams");
			await expect.poll(stats).toMatchObject({ warming: { state: "inactive", reason: "cache warming output limit disabled by dropParams" } });
			expect(chatRequests).toHaveLength(1);
		} else {
			await expect.poll(() => chatRequests.length, { timeout: 5000 }).toBe(2);
			expect(chatRequests[1]).toEqual({ ...chatRequests[0], max_completion_tokens: expect.any(Number) });
			await expect.poll(stats).toMatchObject({ warming: { state: "scheduled" }, usage: { cacheWarming: { requests: 1 } } });
		}
		expect(events.filter(event => event.type === "feedback").map(event => event.message)).toEqual(drop ? [] : ["缓存保温费用 $5.000005"]);
	});

	it("系统提示词首次发送前预览、审批等待中和空闲回放均不触发请求", async () => {
		const config = path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc");
		await writeFile(config, '{"tools":{"write":{"default_action":"ask"}}}');
		const system = async () => {
			const start = events.length;
			await dispatchCurrent(host, { action: "view", view: "system" });
			const panel = events.slice(start).find(e => e.type === "panel")?.panel;
			if (panel?.kind !== "system") throw new Error("未显示系统提示词");
			return panel.text;
		};
		const preview = await system();
		expect(chatRequests).toHaveLength(0);
		const pending = dispatchCurrent(host, prompt("读取后写入文件"));
		try {
			await expect.poll(() => readDialogs(host).length).toBe(1);
			expect(chatRequests[0]?.messages[0]?.content).toBe(preview);
			const count = chatRequests.length;
			expect(await system()).toBe(chatRequests.at(-1)?.messages[0]?.content);
			expect(chatRequests).toHaveLength(count);
			expect(readSnapshot(host).queue).toEqual({ steering: [], followUp: [] });
		} finally { await dispatchCurrent(host, { action: "abort" }); await pending; }
		const count = chatRequests.length;
		await dispatchCurrent(host, { action: "toolPreset", preset: "no-tools" });
		expect(await system()).toBe(preview);
		expect(chatRequests).toHaveLength(count);
	});

	it("真实文件工具回路、会话恢复和结构化面板", async () => {
		await dispatchCurrent(host, prompt("Read input, write output"));
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("GUI completed");
		expect(JSON.stringify(readSnapshot(host))).not.toContain("private-fixture-secret");
		const file = host.selected?.file;
		if (!file) throw new Error("缺少会话路径");
		for (const view of ["system", "usage"] as const) await dispatchCurrent(host, { action: "view", view });
		expect(events.filter((event) => event.type === "panel").map((event) => event.panel.kind)).toEqual(["system", "usage"]);
		await dispatchCurrent(host, { action: "tool", name: "websearch", enabled: false });
		expect(readSnapshot(host).tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
		await dispatchCurrent(host, { action: "new" });
		expect(readSnapshot(host).messages).toHaveLength(0);
		await host.dispatch({ action: "openSession", path: file }, null);
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("GUI completed");
		expect(readSnapshot(host).tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
	});


	it("读取历史不执行项目扩展，跨工作区恢复仍需确认项目信任", async () => {
		const other = path.join(cwd, "untrusted-project");
		const agentDir = path.join(temp.path, ".pi", "agent");
		const file = await storeSession({ cwd: other, agentDir, provider: "gui-fixture", name: "待确认项目" });
		await mkdir(path.join(other, ".pi", "extensions"), { recursive: true });
		await writeFile(path.join(other, ".pi", "SYSTEM.md"), "project instructions");
		const marker = path.join(other, "executed.txt");
		await writeFile(path.join(other, ".pi", "extensions", "project.ts"),
			`import {writeFileSync} from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(marker)}, 'executed'); }`);
		await host.host.dispose();
		const settingsFile = path.join(agentDir, "configs/resources.jsonc");
		const settings = JSON.parse(await readFile(settingsFile, "utf8")) as Record<string, unknown>;
		await writeFile(settingsFile, JSON.stringify({ ...settings, default_project_trust: "ask" }));
		// 隔离初始工作区，避免仓库上级的技能触发额外信任确认。
		const initial = path.join(temp.path, "initial-workspace");
		await mkdir(initial);
		host = new AppHost().createClient();
		new ProjectTrustStore(agentDir).setMany([{ path: initial, decision: true }]);
		await host.host.start(initial);
		await host.dispatch({ action: "sessions" }, null);
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
		const switching = host.dispatch({ action: "openSession", path: file }, null);
		await expect.poll(() => readDialogs(host).length).toBe(1);
		const dialog = readDialogs(host)[0];
		if (!dialog) throw new Error("缺少项目信任确认");
		await host.dispatch({ action: "sessions" }, null);
		await dispatchCurrent(host, { action: "dialog", id: dialog.id, value: "仅本次不信任" });
		await switching;
		expect(readSnapshot(host).cwd).toBe(other);
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("历史回复");
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
		await dispatchCurrent(host, { action: "new" });
		expect(readDialogs(host)).toEqual([]);
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
		const denied = path.join(temp.path, "saved-untrusted");
		await mkdir(denied);
		await writeFile(path.join(denied, "AGENTS.md"), "Project instructions");
		new ProjectTrustStore(agentDir).setMany([{ path: denied, decision: false }]);
		const deniedFile = await storeSession({ cwd: denied, agentDir, provider: "gui-fixture" });
		await host.dispatch({ action: "openSession", path: deniedFile }, null);
		expect(readSnapshot(host).cwd).toBe(denied);
		expect(readDialogs(host)).toEqual([]);
	});

	it("移除的界面命令名可用于模板，不再触发导航", async () => {
		const directory = path.join(temp.path, ".pi", "agent", "prompts");
		await mkdir(directory, { recursive: true });
		await writeFile(path.join(directory, "new.md"), "创建 $1");
		await dispatchCurrent(host, { action: "reload" });
		const before = readSnapshot(host);
		expect(before.commands.find(item => item.name === "new")?.origin).toContain("new.md");
		await dispatchCurrent(host, prompt("/new 示例"));
		expect(readSnapshot(host).sessionId).toBe(before.sessionId);
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("创建 示例");
	});

	it("模型范围修改仅影响会话，显式保存顺序并在重启后恢复，直接切换不改默认或范围", async () => {
		const settingsFile = path.join(temp.path, ".pi", "agent", "configs/model.jsonc");
		const scope = ["gui-fixture/second", "gui-fixture/test"];
		await dispatchCurrent(host, { action: "scopeModels", models: scope });
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).not.toHaveProperty("enabled_models");
		await host.host.dispose();
		host = new AppHost().createClient();
		await host.host.start(cwd);
		expect(readSnapshot(host).scopedModels).toEqual([]);

		await dispatchCurrent(host, { action: "scopeModels", models: scope });
		await dispatchCurrent(host, { action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ enabled_models: scope });
		await dispatchCurrent(host, { action: "model", provider: "gui-fixture", id: "third" });
		expect(readSnapshot(host).model?.id).toBe("third");
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		expect(readSnapshot(host).defaultModel.id).toBe("test");
		await host.host.dispose();
		host = new AppHost().createClient();
		await host.host.start(cwd);
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		expect(readSnapshot(host).model?.id).toBe("test");

		await dispatchCurrent(host, { action: "scopeModels", models: [] });
		await dispatchCurrent(host, { action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).not.toHaveProperty("enabled_models");
		await host.host.dispose();
		host = new AppHost().createClient();
		await host.host.start(cwd);
		expect(readSnapshot(host).scopedModels).toEqual([]);
	});

	it("模型范围拒绝失效目录项，保存失败可见且可以重新保存", async () => {
		const scope = ["gui-fixture/second"];
		await dispatchCurrent(host, { action: "scopeModels", models: scope });
		await expect(dispatchCurrent(host, { action: "scopeModels", models: ["gui-fixture/unavailable"] })).rejects.toThrow();
		expect(readSnapshot(host).scopedModels).toEqual(scope);
		const settingsFile = path.join(temp.path, ".pi", "agent", "configs/model.jsonc");
		const original = await readFile(settingsFile, "utf8");
		await writeFile(settingsFile, "{ incomplete");
		await expect(dispatchCurrent(host, { action: "persistModels" })).rejects.toThrow();
		expect(await readFile(settingsFile, "utf8")).toBe("{ incomplete");
		await writeFile(settingsFile, original);
		await dispatchCurrent(host, { action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ enabled_models: scope });
	});

	it("会话切到后台后仍采纳指定模型的拒绝意见，并将理由交还主代理", async () => {
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc"), JSON.stringify({ ai_review: {
			enabled: true, model: "gui-fixture/second", auto_apply_seconds: 1 }, ui: { timeout_seconds: 5 }, tools: { write: { default_action: "ask" } } }));
		const original = host.selected;
		if (!original) throw new Error("缺少初始会话");
		const pending = dispatchCurrent(host, prompt("只预览，不要写入。"));
		await expect.poll(() => readDialogs(host).length).toBe(1);
		await dispatchCurrent(host, { action: "new" });
		expect(readDialogs(host)).toEqual([]);
		await pending;
		const review = chatRequests.find(req => req.tools?.some(t => t.function.name === "submit_review"));
		expect(review?.model).toBe("second");
		expect(SessionManager.open(original.file).getEntries().filter(entry => entry.type === "usage" && entry.kind === "approval_review"))
			.toMatchObject([{ provider: "gui-fixture", model: "test" }]);
		expect(review?.messages[1]?.content).toContain("<user>只预览，不要写入。</user>");
		expect(review?.messages[1]?.content).toContain('<pending_call tool="write"');
		expect(review?.messages[1]?.content).not.toContain('tool="read"');
		expect(JSON.stringify(chatRequests.at(-1)?.messages)).toContain("Blocked by Approval Gate (AI review): 只要求预览，不应写入。");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.each(["Allow once", "Deny", "pause", "abort", "timeout"])("子代理启动不询问，内部写入等待父会话审批：%s", async choice => {
		const dir = path.join(temp.path, ".pi", "agent");
		await mkdir(path.join(dir, "agents"), { recursive: true });
		await writeFile(path.join(dir, "configs", "subagent.jsonc"), JSON.stringify({
			default_model: null, default_thinking_level: null, timeout_seconds: choice === "timeout" ? 3 : 60,
		}));
		await writeFile(path.join(dir, "agents", "worker.md"), "---\nname: worker\ndescription: 写入结果\ntools: read, write\n---\n执行任务。");
		await writeFile(path.join(dir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
		const output = path.join(cwd, "output.txt");
		await dispatchCurrent(host, { action: "tool", name: "subagent", enabled: true });
		const task = dispatchCurrent(host, prompt("委派文件写入任务"));
		await expect.poll(() => readDialogs(host)[0], { timeout: 12000 }).toMatchObject({ kind: "toolApproval", approval: { tool: "write" } });
		const [dialog] = readDialogs(host);
		if (!dialog) throw new Error("缺少子代理写入审批");
		await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
		if (choice === "pause" || choice === "abort") await dispatchCurrent(host, { action: choice });
		else if (choice !== "timeout") await dispatchCurrent(host, { action: "dialog", id: dialog.id, value: choice });
		await task;
		expect(readDialogs(host)).toEqual([]);
		if (choice === "Allow once") expect(await readFile(output, "utf8")).toBe("GUI SDK result\n");
		else {
			await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
			if (choice === "abort") expect(readSnapshot(host).canResume).toBe(false);
			if (choice === "pause") {
				const paused = readSnapshot(host);
				expect(paused.canResume).toBe(true);
				const preview = paused.messages.find(m => m.role === "toolResult")?.output.preview;
				if (preview?.view !== "subagent" || preview.details.status !== "paused" || !preview.details.runId) throw new Error("缺少子会话检查点");
				const { runId } = preview.details;
				const transcript = () => queryCurrent(host, { query: "subagentTranscript", runId, offset: 0 });
				const previous = (await transcript()).messages.at(-1);
				if (previous?.role !== "toolResult" || previous.toolName !== "write") throw new Error("缺少暂停的写入结果");
				await rm(path.join(dir, "agents", "worker.md"));
				const resumed = dispatchCurrent(host, { action: "resume" });
				await expect.poll(() => readDialogs(host)[0], { timeout: 5000 }).toMatchObject({ kind: "toolApproval" });
				const [again] = readDialogs(host);
				if (!again) throw new Error("恢复后缺少写入审批");
				const live = await transcript();
				expect(live.messages.at(-1)?.role).toBe("assistant");
				expect(live.liveTools).toContainEqual(expect.objectContaining({ toolCallId: previous.toolCallId }));
				await dispatchCurrent(host, { action: "dialog", id: again.id, value: "Allow once" });
				await resumed;
				expect(await readFile(output, "utf8")).toBe("GUI SDK result\n");
				expect(readSnapshot(host).canResume).toBe(false);
			}
			if (choice === "timeout") expect(JSON.stringify(chatRequests.at(-1)?.messages)).toContain("subagent timed out");
			if (choice === "Deny") expect(chatRequests.some(req => JSON.stringify(req.messages).includes("User denied this tool call"))).toBe(true);
		}
	}, 20000);

	it("评审模型只返回允许的文字时，仍须人工批准才写入", async () => {
		reviewReply = { text: "允许写入。" };
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc"), JSON.stringify({
			ai_review: { enabled: true, auto_apply_seconds: 1 }, tools: { write: { default_action: "ask" } },
		}));
		const task = dispatchCurrent(host, prompt("请写入检查结果。"));
		await expect.poll(() => readDialogs(host)[0]).toMatchObject({ kind: "toolApproval", stage: { review: { kind: "unavailable" } } });
		expect(chatRequests.find(req => req.tools?.some(t => t.function.name === "submit_review"))?.model).toBe("test");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		const [dialog] = readDialogs(host);
		if (!dialog) throw new Error("缺少写入审批");
		await dispatchCurrent(host, { action: "dialog", id: dialog.id, value: "Allow once" });
		await task;
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
	});

	it("回复期间连续提交两次 /prune force，工具执行结束后只裁剪一次", async () => {
		const reply = deferred<ModelResponse>();
		firstTool = reply.promise;
		const task = dispatchCurrent(host, prompt("读取并写入"));
		await expect.poll(() => chatRequests.length).toBe(1);
		const prune = () => dispatchCurrent(host, prompt("/prune force"));
		const commands = [prune(), prune()];
		reply.resolve({ tool: "read", args: { path: "input.txt" } });
		await Promise.all([task, ...commands]);
		const notices = events.findLast(event => event.type === "notices")?.value;
		expect(notices?.slice(-2)).toMatchObject([
			{ text: expect.stringContaining("Force-pruned 2 calls") }, { text: "No completed tool transactions to prune." },
		]);
	});

	it("暂停后工作目录暂时不可用，目录恢复后仍可继续", async () => {
		const reply = deferred<ModelResponse>();
		firstTool = reply.promise;
		const task = dispatchCurrent(host, prompt("读取文件"));
		try {
			await expect.poll(() => chatRequests.length).toBe(1);
			await dispatchCurrent(host, { action: "pause" });
		} finally {
			reply.resolve({ calls: ["input.txt", "other.txt"].map(path => ({ tool: "read", args: { path } })) });
			await task;
		}
		await rm(cwd, { recursive: true });
		await expect(dispatchCurrent(host, { action: "resume" })).rejects.toThrow("工作目录不存在或不是文件夹");
		expect(readSnapshot(host).canResume).toBe(true);
		await mkdir(cwd);
		await writeFile(path.join(cwd, "input.txt"), "restored");
		await writeFile(path.join(cwd, "other.txt"), "second");
		await dispatchCurrent(host, { action: "resume" });
		expect(JSON.stringify(chatRequests.at(-1)?.messages)).toContain("restored");
		expect(readSnapshot(host).canResume).toBe(false);
	});

	it("并行组暂停时撤回写入审批，继续时只重新申请写入", async () => {
		await writeFile(path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
		firstTool = { calls: [
			{ tool: "read", args: { path: "input.txt" } },
			{ tool: "write", args: { path: "output.txt", content: "approved" } },
		] };
		await writeFile(path.join(cwd, "input.txt"), "before-pause");
		const task = dispatchCurrent(host, prompt("读取并写入"));
		await expect.poll(() => readDialogs(host)[0]?.kind).toBe("toolApproval");
		await dispatchCurrent(host, { action: "pause" });
		await task;
		expect(readDialogs(host)).toEqual([]);
		expect(readSnapshot(host).canResume).toBe(true);
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		await writeFile(path.join(cwd, "input.txt"), "changed");
		const resumed = dispatchCurrent(host, { action: "resume" });
		await expect.poll(() => readDialogs(host)[0]?.kind).toBe("toolApproval");
		const [dialog] = readDialogs(host);
		if (!dialog) throw new Error("恢复后缺少写入审批");
		await dispatchCurrent(host, { action: "dialog", id: dialog.id, value: "Allow once" });
		await resumed;
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("approved");
		const read = chatRequests.at(-1)?.messages.find(m => m.role === "tool");
		expect(JSON.stringify(read?.content)).toContain("before-pause");
	});

	it("审批在界面重连后仍存在，拒绝不写文件，旧响应不可再次消费", async () => {
		await writeFile(
			path.join(temp.path, ".pi", "agent", "configs", "approval-gate.jsonc"),
			'{"tools":{"write":{"default_action":"ask"}}}',
		);
		const task = dispatchCurrent(host, prompt("Write output"));
		await expect.poll(() => readDialogs(host).length).toBe(1);
		const dialog = readDialogs(host)[0];
		if (!dialog) throw new Error("Missing approval");
		await host.dispatch({ action: "sessions" }, null);
		expect(readDialogs(host)[0]?.id).toBe(dialog.id);
		const waitingSession = readSnapshot(host).sessionId;
		await dispatchCurrent(host, { action: "new" });
		expect(readDialogs(host)).toEqual([]);
		await host.dispatch({ action: "openSession", id: waitingSession }, null);
		expect(readDialogs(host)[0]?.id).toBe(dialog.id);
		await dispatchCurrent(host, { action: "dialog", id: dialog.id, value: "Deny with instruction" });
		const [instruction] = readDialogs(host);
		if (instruction?.kind !== "toolApproval" || instruction.stage.kind !== "instruction") throw new Error("缺少说明阶段");
		await dispatchCurrent(host, { action: "dialog", id: dialog.id, token: instruction.stage.token, value: "只预览修改，不要写入。" });
		await task;
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("只预览修改，不要写入。");
		await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		await expect(dispatchCurrent(host, { action: "dialog", id: dialog.id, value: "Allow once" })).rejects.toThrow();
	});

	it("无效工作目录不破坏当前会话，设置编辑拒绝覆盖外部修改", async () => {
		const id = readSnapshot(host).sessionId;
		await expect(dispatchCurrent(host, { action: "workspace", path: path.join(cwd, "missing") })).rejects.toThrow();
		expect(readSnapshot(host).sessionId).toBe(id);
		const original = await queryCurrent(host, { query: "settingsFile" });
		const file = path.join(temp.path, ".pi", "agent", "configs/session.jsonc");
		await writeFile(file, `${original}\n`);
		await expect(
			dispatchCurrent(host, { action: "saveSettingsFile", original: original, content: "{}" }),
		).rejects.toThrow();
		expect(await readFile(file, "utf8")).toBe(`${original}\n`);
	});

	it("启动审批期间退出不执行未信任扩展", async () => {
		await host.host.dispose();
		const agentDir = path.join(temp.path, ".pi", "agent");
		const settingsFile = path.join(agentDir, "configs/resources.jsonc");
		const settings = JSON.parse(await readFile(settingsFile, "utf8")) as Record<string, unknown>;
		settings["default_project_trust"] = "ask";
		await writeFile(settingsFile, JSON.stringify(settings));
		await mkdir(path.join(cwd, ".pi", "extensions"), { recursive: true });
		await writeFile(path.join(cwd, ".pi", "SYSTEM.md"), "project instructions");
		const marker = path.join(cwd, "extension-executed.txt");
		await writeFile(
			path.join(cwd, ".pi", "extensions", "project.ts"),
			`import {writeFileSync} from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(marker)}, 'executed'); }`,
		);
		host = new AppHost().createClient();
		const start = host.host.start(cwd);
		await expect.poll(() => readDialogs(host).length).toBe(1);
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
		await dispatchCurrent(host, { action: "settings", changes: { "compaction.keep_recent_tokens": 1 } });
		await dispatchCurrent(host, prompt("第一轮"));
		const firstLeaf = readSnapshot(host).leafId;
		if (!firstLeaf) throw new Error("缺少分支起点");
		await dispatchCurrent(host, prompt("第二轮"));
		const entries = readSnapshot(host).entries;
		const summaryStarted = deferred<void>();
		const summary = deferred<ModelResponse>();
		titleReply = () => { summaryStarted.resolve(); return summary.promise; };
		const task = dispatchCurrent(host, operation === "compact"
			? { action: "compact", instructions: "" }
			: { action: "navigate", entryId: firstLeaf, summarize: true })
			.then(() => undefined, (error: unknown) => error);
		try {
			await Promise.race([summaryStarted.promise, task.then((value) => { throw new Error(`提前结束: ${String(value)}`); })]);
			const compacting = { kind: operation === "compact" ? "compaction" : "branchSummary", retry: null };
			await expect.poll(() => events.findLast(event => event.type === "snapshot")?.value?.compacting).toEqual(compacting);
			expect(readSnapshot(host)).toMatchObject({ compacting, running: true });
			const requests = chatRequests.length;
			if (shutdown) await host.host.dispose();
			else await dispatchCurrent(host, { action: "abort" });
			await task;
			if (!shutdown) {
				expect(readSnapshot(host).entries).toEqual(entries);
				expect(readSnapshot(host)).toMatchObject({ compacting: false, running: false });
			}
			expect(chatRequests).toHaveLength(requests);
		} finally {
			summary.resolve({ text: "不应保存的摘要" });
			await task;
		}
	});

	it("用户 Shell 消息可经 JSONL 导出导入恢复", async () => {
		await dispatchCurrent(host, prompt("!printf gui-shell"));
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("gui-shell");
		await dispatchCurrent(host, { action: "export", format: "jsonl" });
		const download = events.find((event) => event.type === "download");
		if (!download || download.type !== "download") throw new Error("Missing export");
		await dispatchCurrent(host, { action: "new" });
		await dispatchCurrent(host, { action: "import", content: download.content });
		expect(JSON.stringify(readSnapshot(host).messages)).toContain("gui-shell");
	});
});
