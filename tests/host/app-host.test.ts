import {
	agentDir, askBeforeWrite, configureProvider, configureTitles, cwd, deleteSession, dispatch, events, host,
	installProjectExtension, newSession, openSession, query, refreshSessions, reload, replies, requests, restartHost, send,
	sessions, setProjectTrust, snapshot, startHost, store, temp, toggle,
} from "./app-fixture.ts";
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
import { describe, expect, it, vi } from "vitest";
import { UserHistoryStore } from "../../src/host/interaction/input-history.ts";
import type { ModelResponse } from "../helpers/model-server.ts";
import { prompt } from "../helpers/session-fixture.ts";
import { assistant } from "../helpers/transcript-fixtures.ts";
import { locateTranscript } from "../../src/client/chat/locate.ts";
import "./catalog/deletion-cases.ts";
import "./catalog/sidebar-cases.ts";
import "./workspace/query-cases.ts";
import "./workspace/ssh-cases.ts";
import "./sessions/queue-cases.ts";
import "./sessions/compaction-cases.ts";
import "./sessions/multi-session-cases.ts";
import "./sessions/new-session-cases.ts";
import "./sessions/recovery-cases.ts";
import "./sessions/settings-cases.ts";
import "./sessions/notification-cases.ts";
import "./sessions/login-cases.ts";
import "./sessions/usage-credit-cases.ts";
import "./sessions/auto-title-cases.ts";
import { dispatchCurrent } from "./current-session.ts";
import { sessionFile, singleDialog, expectMissing } from "./fixtures.ts";

describe("会话宿主", () => {
	it("统计未完成时切换到遥测，立即更新遥测且丢弃迟到的统计", async () => {
		const session = host.selected?.interactive?.runtime.session;
		if (!session) throw new Error("缺少当前会话");
		const prompt = Promise.withResolvers<string>();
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
		expect(snapshot().stats).toEqual({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 });
		const usage = assistant([]).usage;
		usage.cost.total = 0.25;
		usage.cost.totalFromProvider = true;
		const manager = SessionManager.create(cwd);
		const reply = assistant([{ type: "text", text: "历史回复" }], "stop");
		reply.usage.cost.totalFromProvider = true;
		manager.appendMessage(reply);
		manager.appendUsage("cache_warm", "test", "test", usage);
		await openSession(manager.getSessionFile());
		expect(snapshot().stats).toMatchObject({ totalObservedTokens: 4, costUsd: 0.25, costFromProvider: true, latestHitRate: 0 });
	});
	it("认证能力区分仅 OAuth、仅 API Key 和两者兼有的 provider", () => {
		expect(snapshot().providers).toEqual(expect.arrayContaining([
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
		const file = path.join(agentDir, "configs/tools.jsonc");
		const settings = JSON.parse(await readFile(file, "utf8"));
		const configured = defaults === undefined ? settings : { ...settings, default_tools: defaults };
		await writeFile(file, JSON.stringify(configured));
		await newSession();
		expect(snapshot().modelTools.toSorted()).toEqual(expected.toSorted());
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual(configured);
	});
	it("重载保留工具选择，命令目录只提供业务命令和资源", async () => {
		const leaf = snapshot().leafId;
		if (!leaf) throw new Error("缺少初始叶节点");
		await toggle("read", false);
		await dispatch({ action: "navigate", entryId: leaf, summarize: false });
		for (const reloaded of [false, true]) {
			if (reloaded) await reload();
			expect(snapshot().modelTools).not.toContain("read");
			const names = snapshot().commands.map(item => item.name);
			expect(names).toEqual(expect.arrayContaining(["compact", "prune", "skill", "agents", "approval-check", "lsp", "presence", "mcp"]));
			for (const name of ["new", "tools", "stats", "telemetry", "help", "model", "usage", "codex-speed", "export", "quit"]) expect(names).not.toContain(name);
		}
		await toggle("read", true);
		expect(snapshot().modelTools).toContain("read");
		expect(snapshot().inputHistory).toEqual([]);
		expect(requests).toEqual([]);
	});
	it("输入历史去重并提升到最新，斜杠命令不记录，重载后保持一致", async () => {
		await send("first");
		await send("second");
		await send(" first ");
		expect(snapshot().inputHistory).toEqual(["second", "first"]);
		await send("/skill");
		expect(snapshot().inputHistory).toEqual(["second", "first"]);
		await reload();
		expect(snapshot().inputHistory).toEqual(["second", "first"]);
	});
	it("输入历史读取失败时仍打开会话并保留聊天记录", async () => {
		const file = await store();
		using _load = vi.spyOn(UserHistoryStore.prototype, "load").mockRejectedValueOnce(new Error("无法读取历史文件"));
		await openSession(file);
		const current = snapshot();
		expect(current.inputHistory).toEqual([]);
		expect(JSON.stringify(current.messages)).toContain("历史问题");
		expect(events.findLast(event => event.type === "notices")?.value).toContainEqual(expect.objectContaining({
			type: "warning", text: "输入历史不可用: 无法读取历史文件", anchor: current.messages.length,
		}));
	});
	it("文本附件按原生格式前置，正文引用不展开，模型和历史保留原文", async () => {
		const text = "检查 @input.txt";
		const content = "@missing.txt\n# 标题\n$x$\n<script>内容</script>";
		await dispatch({ ...prompt(text), files: [{ name: "notes.md", text: content }] });
		const expected = `<file name="notes.md">\n${content}\n</file>\n检查 @input.txt`;
		expect(requests.find((request) => request.tools)?.messages.find((message) => message.role === "user")?.content).toEqual([{ type: "text", text: expected }]);
		const user = snapshot().messages.find((message) => message.role === "user");
		expect(user?.content).toEqual([{ type: "text", text: expected }]);
		expect(snapshot().inputHistory).toEqual([text]);
		await reload();
		expect(snapshot().messages.find((message) => message.role === "user")).toEqual(user);
		expect(snapshot().inputHistory).toEqual([text]);
	});
	it.each([
		{ text: "检查图片", imageCount: undefined, expected: "检查图片" },
		{ text: "", imageCount: undefined, expected: "" },
		{ text: "检查图片", imageCount: 1, expected: "检查图片" },
		{ text: "检查图片", imageCount: 3, expected: "[Image: primary only, 3 images total.]\n检查图片" },
	])("图片附件不添加文件标签，保留图片和 HEIC 提示：$imageCount / $text", async ({ text, imageCount, expected }) => {
		const data = createCanvas(1, 1).toBuffer("image/png").toString("base64");
		await dispatch({ ...prompt(text), images: [{ data, mimeType: "image/png", ...(imageCount !== undefined && { imageCount }) }] });
		expect(requests.find((request) => request.tools)?.messages.find((message) => message.role === "user")?.content).toEqual([
			...(expected ? [{ type: "text", text: expected }] : []),
			{ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } },
		]);
		await reload();
		const user = snapshot().messages.find(message => message.role === "user");
		const image = Array.isArray(user?.content) && user.content.find(block => block.type === "image");
		if (!image) throw new Error("缺少历史图片");
		expect(await query({ query: "image", id: image.imageId })).toBe(data);
	});
	async function rejectAttachment(command: ReturnType<typeof prompt>) {
		const before = snapshot();
		await expect(dispatch(command), command.text).rejects.toThrow("命令不支持附件，请移除附件后再执行。");
		const after = snapshot();
		expect(after.name).toBe(before.name);
		expect(after.messages).toEqual(before.messages);
		expect(after.inputHistory).toEqual(before.inputHistory);
		expect(requests).toEqual([]);
	}

	async function loadTemplate(name: string, text: string) {
		const directory = path.join(agentDir, "prompts");
		await mkdir(directory, { recursive: true });
		await writeFile(path.join(directory, `${name}.md`), text);
		await reload();
	}

	it.each(["!printf command", "/compact\n保留问题", "/lsp status", "/skill:missing 检查"])("添加文本附件后执行命令会拒绝且不产生副作用：%s", async (text) => {
		await rejectAttachment({ ...prompt(text), files: [{ name: "notes.txt", text: "附件原文" }] });
	});
	it("携带图片的提示词模板在展开前被拒绝", async () => {
		await loadTemplate("attachment-template", "请审查：$ARGUMENTS");
		const data = createCanvas(1, 1).toBuffer("image/png").toString("base64");
		await rejectAttachment({ ...prompt("/attachment-template 检查"), images: [{ mimeType: "image/png", data }] });
	});
	it("没有命名预设时仍可启用通用委派，选择器与实际声明一致", async () => {
		const subagent = () => snapshot().tools.find((tool) => tool.name === "subagent");
		expect(subagent()).toMatchObject({ available: true, enabled: false });
		expect(snapshot().modelTools).not.toContain("subagent");
		await toggle("subagent", true);
		expect(subagent()).toMatchObject({ available: true, enabled: true });
		expect(snapshot().modelTools).toContain("subagent");
		await dispatch({ action: "toolPreset", preset: "vanilla" });
		expect(subagent()).toMatchObject({ available: true, enabled: false });
		expect(snapshot().modelTools).not.toContain("subagent");
	});
	it("上下文删除和替换不改写界面历史，重载后仍能定位原始消息", async () => {
		const manager = SessionManager.create(cwd);
		const userId = manager.appendMessage({ role: "user", content: "原始问题", timestamp: 1 }).id;
		const replyId = manager.appendMessage(assistant([{ type: "text", text: "废弃尝试" }], "error")).id;
		manager.appendContextEdits([{ targetId: replyId, replacement: null }]);
		appendPiReplacement(manager, userId, "模型实际问题");
		await openSession(manager.getSessionFile());
		const check = () => {
			const current = snapshot();
			expect(current.messages).toContainEqual(expect.objectContaining({ role: "user", content: "原始问题" }));
			expect(JSON.stringify(current.messages)).toContain("废弃尝试");
			expect(JSON.stringify(current.messages)).not.toContain("模型实际问题");
			expect(locateTranscript(current, replyId)).toMatchObject({ preview: false, entryIds: [userId, replyId] });
		};
		check();
		await reload();
		check();
	});

	it("主任务结束后生成标题仍更新共享宿主快照与会话列表", async () => {
		const reply = Promise.withResolvers<ModelResponse>();
		replies.title = () => reply.promise;
		await configureTitles({ enabled: true, model: null });
		await send("检查 input.txt 并写入 output.txt");
		expect(snapshot().name).toBe("未命名会话");
		reply.resolve({ text: "检查文件并写入结果" });
		await expect.poll(sessions).toContainEqual(
			expect.objectContaining({ path: host.selected?.file, title: "检查文件并写入结果" }),
		);
		await expect.poll(() => events.findLast(event => event.type === "snapshot")?.value?.name).toBe("检查文件并写入结果");
	});

	it("后台命名失败只通知一次，主会话仍可继续且不重复命名", async () => {
		replies.title = () => ({ text: "" });
		await configureTitles({ enabled: true, model: null });
		await send("命名失败不应影响任务");
		const warnings = () => (events.findLast(event => event.type === "notices")?.value ?? []).filter((notice) => notice.text.startsWith("Auto-title:"));
		await expect.poll(warnings).toEqual([expect.objectContaining({ type: "warning" })]);
		await send("继续执行主任务");
		expect(snapshot().name).toBe("未命名会话");
		expect(JSON.stringify(snapshot().messages)).toContain("GUI completed");
		expect(requests.filter((request) => !request.tools)).toHaveLength(1);
		expect(warnings()).toHaveLength(1);
		expect(events.filter((event) => event.type === "feedback" && event.tone === "error")).toEqual([]);
	});

	it("宿主退出取消尚未完成的后台命名，不等待命名超时", async () => {
		const reply = Promise.withResolvers<ModelResponse>();
		replies.title = () => reply.promise;
		await configureTitles({ enabled: true, model: null });
		try {
			await send("执行后关闭宿主");
			await host.host.dispose();
		} finally { reply.resolve({ text: "不应在退出后写入的标题" }); }
	});

	it("删除启动会话后新页面不会重新打开已删除实例", async () => {
		await send("启动会话");
		const file = sessionFile(host);
		await deleteSession(file);
		const second = host.host.createClient();
		try {
			await expect.poll(() => second.selected?.id).toBe(snapshot().sessionId);
			await dispatchCurrent(second, { action: "rename", name: "新页面" });
			expect(readSnapshot(second).name).toBe("新页面");
			await expectMissing(file);
		} finally { second.close(); }
	});

	it("任务运行期间保存 GUI 设置不重载会话或中断 Shell", async () => {
		const running = send("!printf 'gui-settings-started\\n'; sleep 0.3; printf 'gui-settings-finished\\n'");
		await expect.poll(() => snapshot().canChangeSession).toBe(false);
		const config = await host.query({ query: "guiConfig" }, null);
		await host.dispatch({ action: "saveGuiConfig", original: config.content, content: '{"theme":"dark","session_cache":{"idle_limit":0,"idle_seconds":0.025}}' }, null);
		await running;
		expect(JSON.stringify(snapshot().messages)).toContain("gui-settings-finished");
		expect(snapshot().canChangeSession).toBe(true);
		expect(requests).toHaveLength(0);
	});

	it("命令补全、用量和系统提示词查询不执行命令、不提交提示或写入历史", async () => {
		const before = snapshot();
		const cases: [string, string[]][] = [
			["/lsp", ["status", "reload", "diagnostics"]],
			["/lsp re", ["reload"]],
			["/export j", []],
			["/thinking", []],
			["/unknown ", []],
		];
		for (const [text, expected] of cases) {
			const items = await query({ query: "complete", text });
			expect(items.map((item) => item.value)).toEqual(expected);
		}
		expect(await query({ query: "usage" })).toMatchObject({ providers: expect.any(Array) });
		expect(await query({ query: "systemPrompt" })).toBeTruthy();
		const after = snapshot();
		expect(after.inputHistory).toEqual(before.inputHistory);
		expect(after.messages).toEqual(before.messages);
		expect(after.entries).toEqual(before.entries);
		expect(requests).toHaveLength(0);
	});

	it("切换工作区后读取共享目录的已有历史，不需要导入", async () => {
		delete process.env.PI_CODING_AGENT_DIR;
		const file = await store({ cwd: path.join(cwd, "other-project"), name: "已有会话" });
		const original = await readFile(file, "utf8");
		await refreshSessions();
		expect(sessions()).toEqual([]);
		await dispatch({ action: "workspace", path: path.join(cwd, "other-project") });
		await refreshSessions();
		expect(sessions()).toEqual([
			expect.objectContaining({ path: file, cwd: path.join(cwd, "other-project"), title: "已有会话" }),
		]);
		expect(await readFile(file, "utf8")).toBe(original);
	});

	it("启动自动加载历史，使用配置目录覆盖并向重连页面重放索引", async () => {
		await host.host.dispose();
		const custom = path.join(temp.path, "custom-agent");
		await cp(agentDir, custom, { recursive: true });
		process.env.PI_CODING_AGENT_DIR = custom;
		const file = await store({ agentDir: custom, name: "自定义目录历史" });
		await startHost();
		await expect.poll(sessions).toEqual([
			expect.objectContaining({ path: file, title: "自定义目录历史" }),
		]);
		expect(replayEvents(host).find(event => event.type === "sessions")?.value).toEqual([
			expect.objectContaining({ path: file }),
		]);
	});

	it("索引保留完整工作目录，按活动时间排序且只传输列表元数据", async () => {
		const first = await store({ cwd: path.join(cwd, "a", "project"), name: "较早会话", timestamp: 1000 });
		const second = await store({ cwd: path.join(cwd, "b", "project"), text: "未命名\n历史问题", timestamp: 2000 });
		const other = host.host.createClient();
		await openSession(first);
		await other.dispatch({ action: "openSession", path: second }, null);
		await refreshSessions();
		other.close();
		const items = sessions();
		expect(items).toEqual([
			{ path: second, cwd: path.join(cwd, "b", "project"), title: "未命名 历史问题", modified: new Date(2000).toISOString() },
			{ path: first, cwd: path.join(cwd, "a", "project"), title: "较早会话", modified: new Date(1000).toISOString() },
		]);
	});

	it("恢复历史同时切换工作区，文件工具使用该目录，重命名和新建自动更新列表", async () => {
		const other = path.join(cwd, "another-project");
		const file = await store({ cwd: other, name: "待恢复" });
		await writeFile(path.join(other, "input.txt"), "other workspace\n");
		await openSession(file);
		expect(snapshot()).toMatchObject({ cwd: other, name: "待恢复" });
		expect(JSON.stringify(snapshot().messages)).toContain("历史回复");
		await send("继续检查文件");
		expect(await readFile(path.join(other, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		await expectMissing(path.join(cwd, "output.txt"));
		await Promise.all([
			refreshSessions(),
			dispatch({ action: "rename", name: "已重命名" }),
		]);
		await expect.poll(sessions).toEqual([
			expect.objectContaining({ path: file, title: "已重命名" }),
		]);
		await newSession();
		expect(snapshot().cwd).toBe(other);
		expect(snapshot().messages).toHaveLength(0);
		await send("新会话检查文件");
		await expect.poll(() => sessions()?.length).toBe(2);
	});

	it("历史文件被外部删除后，打开失败不改变当前选择，刷新移除失效记录", async () => {
		const file = await store();
		const id = snapshot().sessionId;
		await refreshSessions();
		expect(sessions()).toEqual([expect.objectContaining({ path: file })]);
		await rm(file);
		await expect(openSession(file)).rejects.toMatchObject({ code: "ENOENT" });
		expect(snapshot().sessionId).toBe(id);
		await expectMissing(file);
		await refreshSessions();
		expect(sessions()).toEqual([]);
	});

	const feedback = () => events.filter(event => event.type === "feedback").map(event => event.message);
	it("缓存未命中按重载后的阈值发送 Toast，分支摘要单独计费并重置缓存基线", async () => {
		const original = '{"cache_misses":false}';
		await host.dispatch({ action: "saveModuleConfig", id: "notices", original: null, content: original }, null);
		await reload();
		const usage = { prompt_tokens: 800, completion_tokens: 10, total_tokens: 810 };
		const cached = { ...usage, prompt_tokens_details: { cached_tokens: 600 } };
		replies.firstTool = { text: "已缓存", usage: cached };
		await send("第一轮");
		const leaf = snapshot().leafId;
		if (!leaf) throw new Error("缺少分支起点");
		replies.firstTool = { text: "重新计费", usage };
		await send("提示关闭");
		expect(feedback()).toEqual([]);
		const content = JSON.stringify({ cache_misses: true, compaction_costs: true,
			thresholds: { cache_miss_noise_tokens: 100, cache_miss_tokens: 800 } });
		await host.dispatch({ action: "saveModuleConfig", id: "notices", original, content }, null);
		await reload();
		await send("再次未命中");
		expect(feedback()).toEqual(["缓存未命中，800 token 重新计费"]);
		replies.title = () => ({ text: "分支摘要", usage });
		await dispatch({ action: "navigate", entryId: leaf, summarize: true });
		await send("新分支首轮");
		expect(feedback()).toEqual(["缓存未命中，800 token 重新计费", "分支摘要计费 810 token"]);
	});

	it("保温后按实际响应模型判断切换，按配置模型估价，压缩后重置基线", async () => {
		await writeConfigs(agentDir, { notices: { cache_misses: true, cache_warming: true, compaction_costs: true,
			thresholds: { cache_miss_cost_usd: 0.005, display_cost_usd: 0.001 } } });
		await configureProvider({ models: [{ id: "configured", cost: { input: 5, cacheWrite: 5, cacheRead: 2, output: 5 } }] });
		const manager = SessionManager.create(cwd);
		manager.appendMessage({ role: "user", content: "第一轮", timestamp: Date.now() });
		const reply = assistant([{ type: "text", text: "已处理" }], "stop");
		manager.appendMessage({ ...reply, provider: "gui-fixture", model: "configured", responseModel: "test" });
		manager.appendUsage("cache_warm", "gui-fixture", "test", { ...reply.usage, input: 2000, totalTokens: 2001 });
		await openSession(manager.getSessionFile());
		expect(feedback()).toEqual([]);
		await dispatch({ action: "settings", changes: { "compaction.keep_recent_tokens": 1 } });
		replies.firstTool = { text: "继续", usage: { prompt_tokens: 3000, completion_tokens: 1, total_tokens: 3001 } };
		await send("第二轮");
		await send("同一响应模型");
		replies.title = () => ({ text: "压缩摘要", usage: { prompt_tokens: 390, completion_tokens: 10, total_tokens: 400 } });
		await dispatch({ action: "compact", instructions: "" });
		await send("压缩后继续");
		expect(feedback()).toEqual([
			"缓存未命中，2,000 token 重新计费，预计多付 $0.006",
			"缓存未命中，3,000 token 重新计费，预计多付 $0.009",
			"上下文压缩计费 800 token，约 $0.004",
		]);
	});

	it.each([false, true])("后台保温保留适配器预算，普通聊天不发送上限，显式删除上限=%s", async drop => {
		await writeConfigs(agentDir, { session: { cache_warming: "idle", compaction: { enabled: false } }, notices: { cache_warming: true } });
		await configureProvider({
			modelOverrides: drop ? { test: { dropParams: ["max_completion_tokens"] } } : {},
			models: [{ id: "test", promptCache: { short: 11, long: 11 }, cost: { input: 5, cacheWrite: 5, cacheRead: 0.1, output: 5 } }],
		});
		replies.firstTool = { text: "done", usage: { prompt_tokens: 1000000, completion_tokens: 1, total_tokens: 1000001 } };
		await reload();
		await host.dispatch({ action: "observe", visible: true, report: "sessionStats" }, null);
		await send("warm this prefix");
		expect(requests[0]).not.toHaveProperty("max_completion_tokens");
		const stats = () => events.findLast(event => event.type === "sessionStats")?.value;
		await expect.poll(stats, { timeout: 3000 }).toMatchObject({
			session: { sessionId: snapshot().sessionId, sessionFile: host.selected?.file, totalMessages: expect.any(Number) },
			warming: { mode: "idle", state: "scheduled", nextWarmAt: expect.any(Number), decision: { action: "warm" } },
		});
		if (drop) {
			await expect.poll(stats, { timeout: 5000 }).toMatchObject({ warming: { state: "inactive", reason: "cache warming output limit disabled by dropParams" } });
			expect(requests).toHaveLength(1);
		} else {
			await expect.poll(() => requests.length, { timeout: 5000 }).toBe(2);
			expect(requests[1]).toEqual({ ...requests[0], max_completion_tokens: expect.any(Number) });
			await expect.poll(stats).toMatchObject({ warming: { state: "scheduled" }, usage: { cacheWarming: { requests: 1 } } });
		}
		expect(feedback()).toEqual(drop ? [] : ["缓存保温费用 $5.000005"]);
	});

	it("系统提示词首次发送前预览、审批等待中和空闲回放均不触发请求", async () => {
		await askBeforeWrite();
		const system = () => query({ query: "systemPrompt" });
		const preview = await system();
		expect(requests).toHaveLength(0);
		const pending = send("读取后写入文件");
		try {
			await expect.poll(() => readDialogs(host).length).toBe(1);
			expect(requests[0]?.messages[0]?.content).toBe(preview);
			const count = requests.length;
			expect(await system()).toBe(requests.at(-1)?.messages[0]?.content);
			expect(requests).toHaveLength(count);
			expect(snapshot().queue).toEqual({ steering: [], followUp: [] });
		} finally { await dispatch({ action: "abort" }); await pending; }
		const count = requests.length;
		await dispatch({ action: "toolPreset", preset: "no-tools" });
		expect(await system()).toBe(preview);
		expect(requests).toHaveLength(count);
	});

	it("真实文件工具回路与会话恢复", async () => {
		await send("Read input, write output");
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
		expect(JSON.stringify(snapshot().messages)).toContain("GUI completed");
		expect(JSON.stringify(snapshot())).not.toContain("private-fixture-secret");
		const file = sessionFile(host);
		await toggle("websearch", false);
		expect(snapshot().tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
		await newSession();
		expect(snapshot().messages).toHaveLength(0);
		await openSession(file);
		expect(JSON.stringify(snapshot().messages)).toContain("GUI completed");
		expect(snapshot().tools.find((tool) => tool.name === "websearch")?.enabled).toBe(false);
	});

	it("读取历史不执行项目扩展，跨工作区恢复仍需确认项目信任", async () => {
		const other = path.join(cwd, "untrusted-project");
		const file = await store({ cwd: other, name: "待确认项目" });
		const marker = await installProjectExtension(other);
		await host.host.dispose();
		await setProjectTrust("ask");
		// 隔离初始工作区，避免仓库上级的技能触发额外信任确认。
		const initial = path.join(temp.path, "initial-workspace");
		await mkdir(initial);
		new ProjectTrustStore(agentDir).setMany([{ path: initial, decision: true }]);
		await startHost(initial);
		await refreshSessions();
		await expectMissing(marker);
		const switching = openSession(file);
		const dialog = await singleDialog(host);
		await refreshSessions();
		await dispatch({ action: "dialog", id: dialog.id, value: "仅本次不信任" });
		await switching;
		expect(snapshot().cwd).toBe(other);
		expect(JSON.stringify(snapshot().messages)).toContain("历史回复");
		await expectMissing(marker);
		await newSession();
		expect(readDialogs(host)).toEqual([]);
		await expectMissing(marker);
		const denied = path.join(temp.path, "saved-untrusted");
		await mkdir(denied);
		await writeFile(path.join(denied, "AGENTS.md"), "Project instructions");
		new ProjectTrustStore(agentDir).setMany([{ path: denied, decision: false }]);
		const deniedFile = await store({ cwd: denied });
		await openSession(deniedFile);
		expect(snapshot().cwd).toBe(denied);
		expect(readDialogs(host)).toEqual([]);
	});

	it("移除的界面命令名可用于模板，不再触发导航", async () => {
		await loadTemplate("new", "创建 $1");
		const before = snapshot();
		expect(before.commands.find(item => item.name === "new")?.origin).toContain("new.md");
		await send("/new 示例");
		expect(snapshot().sessionId).toBe(before.sessionId);
		expect(JSON.stringify(snapshot().messages)).toContain("创建 示例");
	});

	it("模型范围修改仅影响会话，显式保存顺序并在重启后恢复，直接切换不改默认或范围", async () => {
		const settingsFile = path.join(agentDir, "configs/model.jsonc");
		const scope = ["gui-fixture/second", "gui-fixture/test"];
		await dispatch({ action: "scopeModels", models: scope });
		expect(snapshot().scopedModels).toEqual(scope);
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).not.toHaveProperty("enabled_models");
		await restartHost();
		expect(snapshot().scopedModels).toEqual([]);

		await dispatch({ action: "scopeModels", models: scope });
		await dispatch({ action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ enabled_models: scope });
		await dispatch({ action: "model", provider: "gui-fixture", id: "third" });
		expect(snapshot().model?.id).toBe("third");
		expect(snapshot().scopedModels).toEqual(scope);
		expect(snapshot().defaultModel.id).toBe("test");
		await restartHost();
		expect(snapshot().scopedModels).toEqual(scope);
		expect(snapshot().model?.id).toBe("test");

		await dispatch({ action: "scopeModels", models: [] });
		await dispatch({ action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).not.toHaveProperty("enabled_models");
		await restartHost();
		expect(snapshot().scopedModels).toEqual([]);
	});

	it("模型范围拒绝失效目录项，保存失败可见且可以重新保存", async () => {
		const scope = ["gui-fixture/second"];
		await dispatch({ action: "scopeModels", models: scope });
		await expect(dispatch({ action: "scopeModels", models: ["gui-fixture/unavailable"] })).rejects.toThrow();
		expect(snapshot().scopedModels).toEqual(scope);
		const settingsFile = path.join(agentDir, "configs/model.jsonc");
		const original = await readFile(settingsFile, "utf8");
		await writeFile(settingsFile, "{ incomplete");
		await expect(dispatch({ action: "persistModels" })).rejects.toThrow();
		expect(await readFile(settingsFile, "utf8")).toBe("{ incomplete");
		await writeFile(settingsFile, original);
		await dispatch({ action: "persistModels" });
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ enabled_models: scope });
	});

	it("会话切到后台后仍采纳指定模型的拒绝意见，并将理由交还主代理", async () => {
		await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), JSON.stringify({ ai_review: {
			enabled: true, model: "gui-fixture/second", auto_apply_seconds: 1 }, ui: { timeout_seconds: 5 }, tools: { write: { default_action: "ask" } } }));
		const original = host.selected;
		if (!original) throw new Error("缺少初始会话");
		const pending = send("只预览，不要写入。");
		await expect.poll(() => readDialogs(host).length).toBe(1);
		await newSession();
		expect(readDialogs(host)).toEqual([]);
		await pending;
		const review = requests.find(req => req.tools?.some(t => t.function.name === "submit_review"));
		expect(review?.model).toBe("second");
		expect(SessionManager.open(original.file).getEntries().filter(entry => entry.type === "usage" && entry.kind === "approval_review"))
			.toMatchObject([{ provider: "gui-fixture", model: "test" }]);
		expect(review?.messages[1]?.content).toContain("<user>只预览，不要写入。</user>");
		expect(review?.messages[1]?.content).toContain('<pending_call tool="write"');
		expect(review?.messages[1]?.content).not.toContain('tool="read"');
		expect(JSON.stringify(requests.at(-1)?.messages)).toContain("Blocked by Approval Gate (AI review): 只要求预览，不应写入。");
		await expectMissing(path.join(cwd, "output.txt"));
	});

	it.each(["Allow once", "Deny", "pause", "abort", "timeout"])("子代理启动不询问，内部写入等待父会话审批：%s", async choice => {
		await mkdir(path.join(agentDir, "agents"), { recursive: true });
		await writeFile(path.join(agentDir, "configs", "subagent.jsonc"), JSON.stringify({
			default_model: null, default_thinking_level: null, timeout_seconds: choice === "timeout" ? 3 : 60,
		}));
		await writeFile(path.join(agentDir, "agents", "worker.md"), "---\nname: worker\ndescription: 写入结果\ntools: read, write\n---\n执行任务。");
		await askBeforeWrite();
		const output = path.join(cwd, "output.txt");
		await toggle("subagent", true);
		const task = send("委派文件写入任务");
		await expect.poll(() => readDialogs(host)[0], { timeout: 12000 }).toMatchObject({ kind: "toolApproval", approval: { tool: "write" } });
		const [dialog] = readDialogs(host);
		if (!dialog) throw new Error("缺少子代理写入审批");
		await expectMissing(output);
		if (choice === "pause" || choice === "abort") await dispatch({ action: choice });
		else if (choice !== "timeout") await dispatch({ action: "dialog", id: dialog.id, value: choice });
		await task;
		expect(readDialogs(host)).toEqual([]);
		if (choice === "Allow once") expect(await readFile(output, "utf8")).toBe("GUI SDK result\n");
		else {
			await expectMissing(output);
			if (choice === "abort") expect(snapshot().canResume).toBe(false);
			if (choice === "pause") {
				const paused = snapshot();
				expect(paused.canResume).toBe(true);
				const preview = paused.messages.find(m => m.role === "toolResult")?.output.preview;
				if (preview?.view !== "subagent" || preview.details.status !== "paused" || !preview.details.runId) throw new Error("缺少子会话检查点");
				const { runId } = preview.details;
				const transcript = () => query({ query: "subagentTranscript", runId, offset: 0 });
				const previous = (await transcript()).messages.at(-1);
				if (previous?.role !== "toolResult" || previous.toolName !== "write") throw new Error("缺少暂停的写入结果");
				await rm(path.join(agentDir, "agents", "worker.md"));
				const resumed = dispatch({ action: "resume" });
				await expect.poll(() => readDialogs(host)[0], { timeout: 5000 }).toMatchObject({ kind: "toolApproval" });
				const [again] = readDialogs(host);
				if (!again) throw new Error("恢复后缺少写入审批");
				const live = await transcript();
				expect(live.messages.at(-1)?.role).toBe("assistant");
				expect(live.liveTools).toContainEqual(expect.objectContaining({ toolCallId: previous.toolCallId }));
				await dispatch({ action: "dialog", id: again.id, value: "Allow once" });
				await resumed;
				expect(await readFile(output, "utf8")).toBe("GUI SDK result\n");
				expect(snapshot().canResume).toBe(false);
			}
			if (choice === "timeout") expect(JSON.stringify(requests.at(-1)?.messages)).toContain("subagent timed out");
			if (choice === "Deny") expect(requests.some(req => JSON.stringify(req.messages).includes("User denied this tool call"))).toBe(true);
		}
	}, 20000);

	it("评审模型只返回允许的文字时，仍须人工批准才写入", async () => {
		replies.review = { text: "允许写入。" };
		await writeFile(path.join(agentDir, "configs", "approval-gate.jsonc"), JSON.stringify({
			ai_review: { enabled: true, auto_apply_seconds: 1 }, tools: { write: { default_action: "ask" } },
		}));
		const task = send("请写入检查结果。");
		await expect.poll(() => readDialogs(host)[0]).toMatchObject({ kind: "toolApproval", stage: { review: { kind: "unavailable" } } });
		expect(requests.find(req => req.tools?.some(t => t.function.name === "submit_review"))?.model).toBe("test");
		await expectMissing(path.join(cwd, "output.txt"));
		const [dialog] = readDialogs(host);
		if (!dialog) throw new Error("缺少写入审批");
		await dispatch({ action: "dialog", id: dialog.id, value: "Allow once" });
		await task;
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI SDK result\n");
	});

	it("回复期间连续提交两次 /prune force，工具执行结束后只裁剪一次", async () => {
		const reply = Promise.withResolvers<ModelResponse>();
		replies.firstTool = reply.promise;
		const task = send("读取并写入");
		await expect.poll(() => requests.length).toBe(1);
		const prune = () => send("/prune force");
		const commands = [prune(), prune()];
		reply.resolve({ tool: "read", args: { path: "input.txt" } });
		await Promise.all([task, ...commands]);
		const notices = events.findLast(event => event.type === "notices")?.value;
		expect(notices?.slice(-2)).toMatchObject([
			{ text: expect.stringContaining("Force-pruned 2 calls") }, { text: "No completed tool transactions to prune." },
		]);
	});

	it("暂停后工作目录暂时不可用，目录恢复后仍可继续", async () => {
		const reply = Promise.withResolvers<ModelResponse>();
		replies.firstTool = reply.promise;
		const task = send("读取文件");
		try {
			await expect.poll(() => requests.length).toBe(1);
			await dispatch({ action: "pause" });
		} finally {
			reply.resolve({ calls: ["input.txt", "other.txt"].map(path => ({ tool: "read", args: { path } })) });
			await task;
		}
		await rm(cwd, { recursive: true });
		await expect(dispatch({ action: "resume" })).rejects.toThrow("工作目录不存在或不是文件夹");
		expect(snapshot().canResume).toBe(true);
		await mkdir(cwd);
		await writeFile(path.join(cwd, "input.txt"), "restored");
		await writeFile(path.join(cwd, "other.txt"), "second");
		await dispatch({ action: "resume" });
		expect(JSON.stringify(requests.at(-1)?.messages)).toContain("restored");
		expect(snapshot().canResume).toBe(false);
	});

	it("并行组暂停时撤回写入审批，继续时只重新申请写入", async () => {
		await askBeforeWrite();
		replies.firstTool = { calls: [
			{ tool: "read", args: { path: "input.txt" } },
			{ tool: "write", args: { path: "output.txt", content: "approved" } },
		] };
		await writeFile(path.join(cwd, "input.txt"), "before-pause");
		const task = send("读取并写入");
		await expect.poll(() => readDialogs(host)[0]?.kind).toBe("toolApproval");
		await dispatch({ action: "pause" });
		await task;
		expect(readDialogs(host)).toEqual([]);
		expect(snapshot().canResume).toBe(true);
		await expectMissing(path.join(cwd, "output.txt"));
		await writeFile(path.join(cwd, "input.txt"), "changed");
		const resumed = dispatch({ action: "resume" });
		await expect.poll(() => readDialogs(host)[0]?.kind).toBe("toolApproval");
		const [dialog] = readDialogs(host);
		if (!dialog) throw new Error("恢复后缺少写入审批");
		await dispatch({ action: "dialog", id: dialog.id, value: "Allow once" });
		await resumed;
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("approved");
		const read = requests.at(-1)?.messages.find(m => m.role === "tool");
		expect(JSON.stringify(read?.content)).toContain("before-pause");
	});

	it("审批在界面重连后仍存在，拒绝不写文件，旧响应不可再次消费", async () => {
		await askBeforeWrite();
		const task = send("Write output");
		const dialog = await singleDialog(host);
		await refreshSessions();
		expect(readDialogs(host)[0]?.id).toBe(dialog.id);
		const waitingSession = snapshot().sessionId;
		await newSession();
		expect(readDialogs(host)).toEqual([]);
		await host.dispatch({ action: "openSession", id: waitingSession }, null);
		expect(readDialogs(host)[0]?.id).toBe(dialog.id);
		await dispatch({ action: "dialog", id: dialog.id, value: "Deny with instruction" });
		const [instruction] = readDialogs(host);
		if (instruction?.kind !== "toolApproval" || instruction.stage.kind !== "instruction") throw new Error("缺少说明阶段");
		await dispatch({ action: "dialog", id: dialog.id, token: instruction.stage.token, value: "只预览修改，不要写入。" });
		await task;
		expect(JSON.stringify(snapshot().messages)).toContain("只预览修改，不要写入。");
		await expectMissing(path.join(cwd, "output.txt"));
		await expect(dispatch({ action: "dialog", id: dialog.id, value: "Allow once" })).rejects.toThrow();
	});

	it("无效工作目录不破坏当前会话，设置编辑拒绝覆盖外部修改", async () => {
		const id = snapshot().sessionId;
		await expect(dispatch({ action: "workspace", path: path.join(cwd, "missing") })).rejects.toThrow();
		expect(snapshot().sessionId).toBe(id);
		const original = await query({ query: "settingsFile" });
		const file = path.join(agentDir, "configs/session.jsonc");
		await writeFile(file, `${original}\n`);
		await expect(dispatch({ action: "saveSettingsFile", original, content: "{}" })).rejects.toThrow();
		expect(await readFile(file, "utf8")).toBe(`${original}\n`);
	});

	it("启动审批期间退出不执行未信任扩展", async () => {
		await host.host.dispose();
		await setProjectTrust("ask");
		const marker = await installProjectExtension(cwd);
		const start = startHost();
		await expect.poll(() => readDialogs(host).length).toBe(1);
		await expectMissing(marker);
		await host.host.dispose();
		await start;
		await expectMissing(marker);
	});

	it.each([
		{ operation: "compact", shutdown: false },
		{ operation: "compact", shutdown: true },
		{ operation: "navigate", shutdown: false },
		{ operation: "navigate", shutdown: true },
	] as const)("$operation 等待模型时取消，shutdown=$shutdown", async ({ operation, shutdown }) => {
		await dispatch({ action: "settings", changes: { "compaction.keep_recent_tokens": 1 } });
		await send("第一轮");
		const firstLeaf = snapshot().leafId;
		if (!firstLeaf) throw new Error("缺少分支起点");
		await send("第二轮");
		const entries = snapshot().entries;
		const summaryStarted = Promise.withResolvers<void>();
		const summary = Promise.withResolvers<ModelResponse>();
		replies.title = () => { summaryStarted.resolve(); return summary.promise; };
		const task = dispatch(operation === "compact"
			? { action: "compact", instructions: "" }
			: { action: "navigate", entryId: firstLeaf, summarize: true })
			.then(() => undefined, (error: unknown) => error);
		try {
			await Promise.race([summaryStarted.promise, task.then((value) => { throw new Error(`提前结束: ${String(value)}`); })]);
			const compacting = { kind: operation === "compact" ? "compaction" : "branchSummary", retry: null };
			await expect.poll(() => events.findLast(event => event.type === "snapshot")?.value?.compacting).toEqual(compacting);
			expect(snapshot()).toMatchObject({ compacting, running: true });
			const count = requests.length;
			if (shutdown) await host.host.dispose();
			else await dispatch({ action: "abort" });
			await task;
			if (!shutdown) {
				expect(snapshot().entries).toEqual(entries);
				expect(snapshot()).toMatchObject({ compacting: false, running: false });
			}
			expect(requests).toHaveLength(count);
		} finally {
			summary.resolve({ text: "不应保存的摘要" });
			await task;
		}
	});

	it("用户 Shell 消息可经 JSONL 导出导入恢复", async () => {
		await send("!printf gui-shell");
		expect(JSON.stringify(snapshot().messages)).toContain("gui-shell");
		const id = snapshot().sessionId;
		await newSession();
		const download = await host.query({ query: "export", format: "jsonl" }, id);
		expect(download).toMatchObject({ name: `${id}.jsonl`, mimeType: "application/x-ndjson" });
		await dispatch({ action: "import", content: download.content });
		expect(JSON.stringify(snapshot().messages)).toContain("gui-shell");
	});
});
