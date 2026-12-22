import { listen } from "./mcp-http.ts";
import { useHostHome, disableBackground, sessionFile, writeModel } from "../fixtures.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import type { AppClient } from "../../../src/host/client.ts";
import { startModelServer, type ModelResponse, type ModelRequest } from "../../helpers/model-server.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { writeMcpFixture } from "../../helpers/mcp-fixture.ts";
import { currentSession } from "../current-session.ts";

const temp = useHostHome("opi-gui-mcp-");
let host: AppClient;
let model: Awaited<ReturnType<typeof startModelServer>>;
let response: ModelResponse;
let chatRequests: ModelRequest[];
let mcpFile: string;
let fixture: string;
const probe = "mcp__fixture__probe";
const refresh = "mcp__fixture__refresh";
const { dispatch, query, snapshot, send, toggle, reload } = currentSession(() => host);
const active = () => snapshot().modelTools;
const tool = (name: string) => snapshot().tools.find(tool => tool.name === name);
const probeTool = () => tool(probe);
const declared = (index = -1) => chatRequests.at(index)?.tools?.map(tool => tool.function.name);
const lastTool = () => chatRequests.at(-1)?.messages.findLast(message => message.role === "tool");

async function invoke(text: string, tool: string, args: Record<string, unknown> = {}) {
	response = { tool, args };
	await send(text);
	return JSON.stringify(lastTool());
}

const script = (text: string, code: string) => invoke(text, "codemode", { code });
const searchProbe = (text: string) => invoke(text, "tool_search", { query: "MCP_VISIBILITY_probe", limit: 1 });

async function expectProbe(text: string) {
	expect(await invoke(text, probe), text).toContain("MCP_RESULT_probe");
}

beforeEach(async () => {
	await disableBackground(temp.agentDir);
	response = { text: "done" };
	chatRequests = [];
	model = await startModelServer((request) => {
		if (!Array.isArray(request.messages)) return { text: "" };
		chatRequests.push(request);
		const lastUser = request.messages.findLastIndex((message) => message.role === "user");
		return request.messages.slice(lastUser + 1).some((message) => message.role === "tool") ? { text: "done" } : response;
	});
	await writeModel(temp.agentDir, model.url, "fixture", {
		models: [{ id: "test", name: "Test", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	});
	fixture = await writeMcpFixture(temp.path);
	mcpFile = path.join(temp.agentDir, "mcp.json");
	host = new AppHost().createClient();
});
afterEach(async () => {
	try { await host?.host.dispose(); }
	finally { await model?.close(); }
});

const defaults = { resources: { default_project_trust: "never" }, model: { default_provider: "fixture", default_model: "test" } };
const sessionDefaults = {
	...defaults,
	model: { ...defaults.model, retry: { enabled: false } },
	session: { compaction: { enabled: false } },
};
const saveMcp = (original: string | null, content: string) => host.dispatch({ action: "saveMcpConfig", original, content }, null);
const readMcp = () => readFile(mcpFile, "utf8");
const disabledConfig = () => JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture], enabled: false } } });
const toolNames = () => snapshot().tools.map(tool => tool.name);

async function reopen() {
	const file = sessionFile(host);
	await host.host.dispose();
	host = new AppHost().createClient();
	await host.host.start(temp.path);
	await host.dispatch({ action: "openSession", path: file }, null);
}

async function start(exposure: string, codemode = true, servers = ["fixture"]) {
	await writeConfigs(temp.agentDir, { ...sessionDefaults, tools: { default_tools: codemode ? ["codemode"] : ["read"] } });
	await writeFile(mcpFile, JSON.stringify({ mcpServers: Object.fromEntries(servers.map((name) => [name, { command: process.execPath, args: [fixture], exposure }])) }));
	await host.host.start(temp.path);
	await expect.poll(() => snapshot().tools.find((tool) => tool.mcp)).toMatchObject({ enabled: true, callable: true });
}

it("预览和首次请求使用同一份脚本目录，未信任项目不能重新启用内置工具", async () => {
	const settings = { default_tools: ["codemode", "read"], extensions: ["!builtin:*", "+builtin:codemode"] };
	const project = path.join(temp.path, ".pi");
	await mkdir(project);
	await writeConfigs(project, { tools: { extensions: ["+builtin:tool-search", "-builtin:codemode"] } });
	await writeConfigs(temp.agentDir, { ...defaults, tools: settings });
	await host.host.start(temp.path);
	expect(snapshot().tools.some(t => t.name === "tool_search")).toBe(false);
	expect(active()).toEqual(["codemode"]);
	const preview = await query({ query: "systemPrompt" });
	expect(preview).toContain("read(args:");
	await script("查看脚本目录", 'text(await api("read"));');
	const first = chatRequests[0];
	expect(first?.tools?.map(t => t.function.name)).toEqual(["codemode"]);
	expect(first?.messages[0]?.content).toBe(preview);
	expect(lastTool()?.content).toContain("read(args:");
	await writeConfigs(temp.agentDir, { tools: { ...settings, extensions: ["-builtin:codemode"] } });
	await reload();
	const reloaded = snapshot();
	expect(reloaded.tools.some(t => t.name === "codemode")).toBe(false);
	expect(reloaded.tools.some(t => t.name === "tool_search")).toBe(true);
	expect(reloaded.modelTools).toEqual(["read"]);
});

it("禁用 MCP 后，内置预设替换当前选择并用于模型请求，不改写用户默认值", async () => {
	const settingsFile = path.join(temp.agentDir, "configs/tools.jsonc");
	await writeConfigs(temp.agentDir, { ...sessionDefaults, tools: { default_tools: ["read"], extensions: ["-builtin:mcp"] } });
	await host.host.start(temp.path);
	const original = await readFile(settingsFile, "utf8");
	expect(snapshot().tools.some((tool) => tool.mcp)).toBe(false);
	await toggle("codemode", true);
	expect(snapshot().toolPreset).toBeNull();
	const offline = ["bash", "edit", "find", "grep", "read", "skill", "write"];
	for (const [preset, expected] of [
		["vanilla", [...offline, "websearch", "webfetch"]],
		["web-chat", ["websearch", "webfetch"]],
		["offline", offline],
		["no-tools", []],
	] as const) {
		await dispatch({ action: "toolPreset", preset });
		const current = snapshot();
		expect(current.toolPreset).toBe(preset);
		expect(current.tools.filter((tool) => tool.enabled).map((tool) => tool.name).sort()).toEqual([...expected].sort());
		await send(`使用 ${preset} 预设`);
		expect((chatRequests.at(-1)?.tools ?? []).map((tool) => tool.function.name).sort()).toEqual([...expected].sort());
	}
	expect(await readFile(settingsFile, "utf8")).toBe(original);
});

it("读取默认值时直接工具已经就绪，重载后仍只比较普通工具", async () => {
	await start("direct", false);
	const runtime = host.selected?.interactive?.runtime;
	if (!runtime) throw new Error("缺少活动会话");
	const { workspace, session } = runtime;
	const loadDefaults = workspace.loadDefaults;
	vi.spyOn(workspace, "loadDefaults").mockImplementationOnce(async input => {
		await expect.poll(() => session.selection.snapshot().modelTools).toContain(probe);
		return loadDefaults(input);
	});
	await reload();
	expect(active()).toContain(probe);
	expect(snapshot().toolDefaultsChanged).toBe(false);
});

it.each(["direct", "deferred"])("%s 工具的声明、开关和分支恢复不参与普通工具默认值比较和保存", async exposure => {
	await start(exposure, false);
	if (exposure === "deferred") await searchProbe("加载待调用工具");
	else await send("记录直接工具");
	const leaf = snapshot().leafId;
	if (!leaf) throw new Error("缺少分支节点");
	expect(active()).toContain(probe);
	expect(snapshot().toolDefaultsChanged).toBe(false);
	await toggle(probe, false);
	expect(snapshot().toolDefaultsChanged).toBe(false);
	await dispatch({ action: "navigate", entryId: leaf, summarize: false });
	expect(active()).toContain(probe);
	expect(snapshot().toolDefaultsChanged).toBe(false);
	await toggle("write", true);
	expect(snapshot().toolDefaultsChanged).toBe(true);
	await dispatch({ action: "persistTools" });
	expect(snapshot().toolDefaultsChanged).toBe(false);
	const saved = JSON.parse(await readFile(path.join(temp.agentDir, "configs/tools.jsonc"), "utf8"));
	expect(saved.default_tools).toEqual(["read", "write"]);
});

it.each(["deferred", "direct"])("%s 工具在切换内置预设后保留选择，不参与预设匹配", async (exposure) => {
	await start(exposure, false);
	await toggle(probe, false);
	const choices = () => snapshot().tools.filter((tool) => tool.mcp)
		.map(({ name, enabled, available }) => ({ name, enabled, available }));
	const original = choices();
	for (const preset of ["vanilla", "web-chat", "offline", "no-tools"] as const) {
		await dispatch({ action: "toolPreset", preset });
		expect(snapshot().toolPreset).toBe(preset);
		expect(choices()).toEqual(original);
	}
	expect(snapshot().tools.filter((tool) => !tool.mcp && tool.name !== "tool_search").every((tool) => !tool.enabled)).toBe(true);
	expect(active()).not.toContain(probe);
	expect(active()).toContain(exposure === "direct" ? refresh : "tool_search");
	await toggle("read", true);
	expect(snapshot().toolPreset).toBeNull();
});

it.each(["deferred", "direct"])("%s 服务总开关保留单工具选择和排列，批量关闭隔离搜索和调用", async (exposure) => {
	await start(exposure, false, ["fixture", "other"]);
	const original = await readMcp();
	await expect.poll(() => snapshot().tools.filter((tool) => tool.mcpServer)).toHaveLength(4);
	const originalOrder = toolNames();
	await toggle(probe, false);
	await dispatch({ action: "mcpServers", names: ["fixture"], enabled: false });
	await dispatch({ action: "mcpServers", names: ["fixture", "other"], enabled: false });
	expect(snapshot().tools.filter((tool) => tool.mcpServer).every((tool) => !tool.enabled && !tool.callable && !tool.available)).toBe(true);
	expect(active()).not.toContain("tool_search");
	expect(toolNames()).toEqual(originalOrder);
	expect(await invoke("旧上下文不能绕过总开关", probe)).not.toContain("MCP_RESULT_probe");
	await toggle("codemode", true);
	const result = await script("脚本不能发现或调用关闭的服务工具", 'text(await api({query:"MCP_VISIBILITY"})); text(await tools.mcp__fixture__refresh({}));');
	expect(result).toContain("nothing matches");
	expect(result).not.toContain("MCP_RESULT_refresh");
	await dispatch({ action: "mcpServers", names: ["fixture", "other"], enabled: true });
	expect(probeTool()).toMatchObject({ available: true, enabled: false });
	expect(tool(refresh)).toMatchObject({ enabled: true, callable: true });
	expect(toolNames()).toEqual(originalOrder);
	expect(await script("恢复后调用", `text(await tools.${refresh}({}));`)).toContain("MCP_RESULT_refresh");
	expect(await readMcp()).toBe(original);
});

it.each(["direct", "deferred", "codemode"])("%s 工具参数无法直接声明时，只能从脚本发现和调用", async exposure => {
	await writeMcpFixture(temp.path, { scriptOnly: true });
	await start(exposure, false);
	expect(active()).not.toContain("tool_search");
	await send("普通模式");
	const names = declared(0);
	expect(names).not.toContain(probe);
	expect(names).not.toContain("tool_search");
	await toggle("codemode", true);
	const result = await script("脚本模式", 'text(await api("fixture")); text(await tools.mcp__fixture__probe({}));');
	expect(result).toContain("$vectorSearch");
	expect(result).toContain("MCP_RESULT_probe");
});

const resources = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];
const resourceTools = () => snapshot().tools.filter(tool => resources.includes(tool.name));
it("共享资源独立于服务工具开关，关闭后不可搜索调用，重载保留选择", async () => {
	await writeMcpFixture(temp.path, { resources: true });
	await start("codemode");
	await expect.poll(resourceTools).toHaveLength(3);
	await dispatch({ action: "mcpServers", names: ["fixture"], enabled: false });
	const result = await script("独立资源入口仍可使用", 'text(await tools.list_mcp_resources({})); text(await tools.read_mcp_resource({server:"fixture",uri:"fixture://document"}));');
	expect(result).toContain("fixture://document");
	expect(result).toContain("RESOURCE_RESULT");
	const originalOrder = toolNames();
	for (const name of resources) await toggle(name, false);
	expect(toolNames()).toEqual(originalOrder);
	const hidden = await script("资源关闭后不可搜索和调用", 'text(await api({query:"resources"})); text(await tools.read_mcp_resource({server:"fixture",uri:"fixture://document"}));');
	expect(hidden).toContain("nothing matches");
	expect(hidden).not.toContain("RESOURCE_RESULT");
	await toggle("codemode", false);
	await reload();
	await expect.poll(resourceTools).toHaveLength(3);
	expect(resourceTools().every((tool) => !tool.enabled && !tool.callable)).toBe(true);
	expect(active()).not.toContain("tool_search");
	await toggle("read_mcp_resource", true);
	expect(active()).toContain("tool_search");
	expect(active()).not.toContain("read_mcp_resource");
	await invoke("搜索加载重新开启的资源工具", "tool_search", { query: "read_mcp_resource", limit: 1 });
	expect(active()).toContain("read_mcp_resource");
	expect(active()).not.toContain("tool_search");
	expect(await invoke("单独恢复资源读取", "read_mcp_resource", { server: "fixture", uri: "fixture://document" })).toContain("RESOURCE_RESULT");
	expect(tool("list_mcp_resources")).toMatchObject({ enabled: false });
});

it("仅提供资源的服务无需专属工具即可读取资源", async () => {
	await writeMcpFixture(temp.path, { resourceOnly: true });
	await start("codemode");
	await expect.poll(resourceTools).toHaveLength(3);
	expect(snapshot().tools.some((tool) => tool.mcpServer)).toBe(false);
	expect(await script("读取服务资源", 'text(await tools.read_mcp_resource({server:"fixture",uri:"fixture://document"}));')).toContain("RESOURCE_RESULT");
});

it.each(["codemode", "codemode-deferred", "deferred", "direct"])("%s 工具关闭后不声明、不被搜索发现，重新启用恢复调用", async (exposure) => {
	await start(exposure);
	const original = await readMcp();
	await toggle(probe, false);
	await toggle(refresh, false);
	expect(probeTool()).toMatchObject({ mcp: true, enabled: false, callable: false });
	const result = await script("搜索已关闭的 MCP 工具", 'return await api({namespace:"fixture"});');
	const request = chatRequests[0];
	expect(JSON.stringify(request?.tools)).not.toContain(probe);
	expect(JSON.stringify(request?.messages)).not.toContain("mcp__fixture");
	expect(result).toContain("no namespace named");
	expect(result).not.toContain(probe);
	await toggle("codemode", false);
	await toggle("tool_search", true);
	expect(tool("tool_search")).toMatchObject({ available: false, enabled: false });
	response = { text: "done" };
	await send("没有候选工具时不能启用搜索");
	expect(declared() ?? []).not.toContain("tool_search");
	expect(probeTool()).toMatchObject({ enabled: false, callable: false });
	await toggle(probe, true);
	if (exposure !== "direct") {
		expect(active()).not.toContain(probe);
		expect(active()).toContain("tool_search");
		await searchProbe("重新勾选的延迟工具仍通过搜索加载");
	}
	expect(active()).toContain(probe);
	expect(active()).not.toContain("tool_search");
	await expectProbe("普通模式直接调用已加载的工具");
	expect(declared()).toContain(probe);
	await toggle("codemode", true);
	expect(probeTool()).toMatchObject({ enabled: true, callable: true });
	expect(await script("调用重新启用的工具", `text(await tools.${probe}({}));`)).toContain("MCP_RESULT_probe");
	expect(await readMcp()).toBe(original);
});

it("服务和单工具选择在刷新、重载和分支恢复后保留，新会话独立", async () => {
	await start("codemode");
	await send("建立会话");
	const firstId = snapshot().sessionId;
	const originalLeaf = snapshot().leafId;
	const originalDescription = probeTool()?.description;
	await toggle(probe, false);
	await script("刷新服务工具列表", `text(await tools.${refresh}({}));`);
	await expect.poll(() => probeTool()?.description).not.toBe(originalDescription);
	expect(probeTool()).toMatchObject({ enabled: false, callable: false });
	await expect.poll(() => tool("mcp__fixture__extra")).toMatchObject({ enabled: true });
	await dispatch({ action: "mcpServers", names: ["fixture"], enabled: false });
	const disabledLeaf = snapshot().leafId;
	const expectDisabled = () => expect.poll(probeTool).toMatchObject({ available: false, enabled: false, callable: false });
	if (!originalLeaf || !disabledLeaf) throw new Error("缺少分支节点");
	await reload();
	await expectDisabled();
	await dispatch({ action: "navigate", entryId: originalLeaf, summarize: false });
	await expect.poll(probeTool).toMatchObject({ enabled: true, callable: true });
	await dispatch({ action: "navigate", entryId: disabledLeaf, summarize: false });
	await expectDisabled();
	await dispatch({ action: "new" });
	await expect.poll(probeTool).toMatchObject({ enabled: true, callable: true });
	await host.dispatch({ action: "openSession", id: firstId }, null);
	await expectDisabled();
	await reopen();
	await expectDisabled();
	await dispatch({ action: "mcpServers", names: ["fixture"], enabled: true });
	expect(probeTool()).toMatchObject({ available: true, enabled: false, callable: false });
	expect(tool(refresh)).toMatchObject({ enabled: true, callable: true });
	await saveMcp(await readMcp(), disabledConfig());
	expect(tool(refresh)).toMatchObject({ enabled: true });
	await reload();
	expect(probeTool()).toBeUndefined();
});

it.each(["response", "compaction"])("%s 期间扩展重载被拒绝，不丢失 MCP 选择和控制", async (operation) => {
	await start("direct", false);
	await send("建立会话");
	await toggle(probe, false);
	response = { text: "done", chunks: ["first", "last"], intervalMs: 200 };
	await dispatch({ action: "settings", changes: { "compaction.keep_recent_tokens": 1 } });
	const running = dispatch(operation === "response" ? prompt("保持响应") : { action: "compact", instructions: "" });
	try {
		await expect.poll(snapshot).toMatchObject(operation === "response" ? { streaming: true } : { compacting: { kind: "compaction" } });
		await expect(reload()).rejects.toThrow("等待当前操作结束");
		expect(probeTool()).toMatchObject({ enabled: false, callable: false, available: true });
	} finally { await running; }
	await toggle(probe, true);
	await expectProbe("被拒绝的重载后继续调用");
});

it("配置重载失败保留原工具和全部上次生效的配置", async () => {
	await start("direct", false);
	const previous = snapshot();
	await writeConfigs(temp.agentDir, { session: { images: { block_images: true } } });
	await writeFile(path.join(temp.agentDir, "configs/tools.jsonc"), "{invalid");
	await expect(reload()).rejects.toThrow("tools");
	expect(snapshot().settings).toEqual(previous.settings);
	await expectProbe("重载失败后继续调用");
});

it("重载期间可重放工具列表，禁用 MCP 后移除工具，重新启用后可调用", async () => {
	await start("direct", false);
	const previous = snapshot();
	expect(previous.modelTools).toContain(probe);
	const file = path.join(temp.agentDir, "configs/tools.jsonc");
	const original = await readFile(file, "utf8");
	const content = JSON.stringify({ ...JSON.parse(original), extensions: ["-builtin:mcp"] });
	const settings = host.selected?.interactive?.runtime.session.settingsManager;
	if (!settings) throw new Error("缺少会话设置");
	const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	const reloadSettings = settings.reload.bind(settings);
	vi.spyOn(settings, "reload").mockImplementationOnce(async () => { entered.resolve(); await release.promise; await reloadSettings(); });
	await writeFile(file, content);
	const loading = reload();
	try {
		await Promise.race([entered.promise, loading.then(() => { throw new Error("重载未等待设置"); })]);
		const during = snapshot();
		expect(during.tools).toEqual(previous.tools);
		expect(during.modelTools).toEqual(previous.modelTools);
	} finally { release.resolve(); await loading; }
	expect(probeTool()).toBeUndefined();
	await send("重载后不再有 MCP 服务");
	expect(declared(0)).not.toContain(probe);
	await writeFile(file, original);
	await reload();
	await expect.poll(probeTool).toMatchObject({ enabled: true, callable: true });
	await expectProbe("调用重新启用的工具");
});

it.each(["codemode", "deferred"])("普通模式搜索 %s MCP 工具并直接调用，切换模式不改变加载选择", async (exposure) => {
	await start(exposure, false);
	const original = await readMcp();
	expect(active()).toContain("tool_search");
	expect(active()).not.toContain("codemode");
	const initialTools = active();
	await searchProbe("查找探测工具");
	expect(declared(0)).toEqual(initialTools);
	expect(initialTools).not.toContain(probe);
	expect(JSON.stringify(chatRequests[0]?.messages)).toContain("mcp__fixture");
	expect(JSON.stringify(chatRequests[0]?.messages)).not.toContain("codemode scripts");
	expect(active()).toContain(probe);
	expect(declared()).toContain(probe);
	await expectProbe("直接调用已加载工具");

	await toggle("codemode", true);
	expect(active()).not.toContain("tool_search");
	const discovery = await script("脚本搜索包含已加载和未加载工具", 'return await api("fixture");');
	expect(discovery).toContain("MCP_VISIBILITY_NAMESPACE");
	expect(discovery).toContain(probe);
	expect(discovery).toContain(refresh);
	const scriptedTools = declared() ?? [];
	expect(scriptedTools).toContain("codemode");
	expect(scriptedTools).not.toContain("tool_search");
	await toggle("codemode", false);
	expect(active()).toEqual([...initialTools, probe]);
	await reload();
	const callRestored = async () => {
		await expect.poll(active).toContain(probe);
		await expectProbe("直接调用恢复的工具");
		expect(declared()).toContain(probe);
	};
	// 发起普通模式请求后，SDK 才把本轮工具选择写入可恢复的历史。
	await callRestored();
	await reopen();
	await callRestored();
	expect(await readMcp()).toBe(original);
});

async function gatedRefresh(codemode: boolean) {
	const entered = path.join(temp.path, "refresh-started"), release = path.join(temp.path, "refresh-release");
	fixture = await writeMcpFixture(temp.path, { holdRefresh: { entered, release } });
	await start("direct", codemode);
	return { entered, release };
}

it("父脚本仍在运行时保存子调用耗时，完成并重载后仍可查看", async () => {
	const { release } = await gatedRefresh(true);
	const task = script("查看子调用耗时", `await tools.${probe}({}); await tools.${refresh}({}); text("done");`);
	try {
		await expect.poll(() => snapshot().liveTools[0]?.nestedCalls?.calls.find(call => call.name === probe))
			.toMatchObject({ status: "ok", durationMs: expect.any(Number) });
		const { messages, liveTools } = snapshot();
		const reply = messages.findLast(message => message.role === "assistant");
		expect(liveTools).toHaveLength(1);
		expect(reply?.content).toContainEqual(expect.objectContaining({ type: "toolCall", name: "codemode", id: liveTools[0]?.toolCallId }));
	} finally { await writeFile(release, ""); await task; }
	expect(snapshot().liveTools).toEqual([]);
	const complete = snapshot().messages.find((message) => message.role === "toolResult" && message.toolName === "codemode");
	expect(complete).toMatchObject({ durationMs: expect.any(Number), nestedCalls: { calls: expect.arrayContaining([expect.objectContaining({ name: probe, durationMs: expect.any(Number) })]) } });
	await reload();
	expect(snapshot().messages.find((message) => message.role === "toolResult" && message.toolName === "codemode")).toEqual(complete);
});

it.each(["codemode", "deferred"])("直接调用未加载的 %s 工具时，仅在脚本可调用时提示用法", async exposure => {
	await start(exposure);
	expect(await invoke("直接调用未加载的工具", probe)).toContain(`Use codemode: await tools.${probe}(args)`);
	expect(declared()).not.toContain(probe);
	expect(await script("按提示调用", `text(await tools.${probe}({}));`)).toContain("MCP_RESULT_probe");
	await toggle(probe, false);
	expect(await invoke("工具已禁用", probe)).toContain(`Tool ${probe} not found`);
	await toggle("codemode", false);
	expect(await invoke("脚本模式已关闭", refresh)).toContain(`Tool ${refresh} not found`);
});

it("脚本模式阻止模型绕过脚本直接调用 MCP，嵌套调用仍可执行", async () => {
	await start("direct");
	await toggle(probe, false);
	await send("建立不含 probe 的目录");
	await toggle(probe, true);
	const blocked = await invoke("旧上下文请求直接调用", probe);
	expect(active()).toEqual(declared());
	expect(blocked).toContain("Codemode is active");
	expect(blocked).not.toContain("MCP_RESULT_probe");
	expect(await script("通过脚本执行", `text(await tools.${probe}({}));`)).toContain("MCP_RESULT_probe");
});

it("普通模式的搜索入口在全部加载、隐藏和恢复后自动更新", async () => {
	await start("codemode", false);
	await invoke("加载全部 MCP 工具", "tool_search", { query: "MCP_VISIBILITY" });
	expect(active()).not.toContain("tool_search");
	await toggle(probe, false);
	await toggle(refresh, false);
	expect(active()).not.toContain("tool_search");
	await dispatch({ action: "new" });
	await expect.poll(active).toContain("tool_search");
	expect(active()).not.toContain("codemode");
});

it("关闭宿主先等待活动工具完成取消并落盘，再关闭内置服务", async () => {
	const { entered, release } = await gatedRefresh(false);
	const session = host.selected?.interactive?.runtime.session, file = host.selected?.file;
	if (!session || !file) throw new Error("缺少活动会话");
	let settled = false, resultAtShutdown: string | undefined;
	session.agent.subscribe(event => { if (event.type === "tool_execution_end" && event.toolName === refresh) settled = true; });
	const close = session.bindings.close.bind(session.bindings);
	vi.spyOn(session.bindings, "close").mockImplementation(async reason => {
		if (reason === "quit" && settled) resultAtShutdown = await readFile(file, "utf8");
		return close(reason);
	});
	const running = invoke("等待退出", refresh);
	try {
		await expect.poll(() => readFile(entered, "utf8").catch(() => "")).toBe("started");
		await host.host.dispose();
		await running;
		expect(resultAtShutdown?.split("\n").filter(Boolean).map(line => JSON.parse(line).message)).toContainEqual(expect.objectContaining({ role: "toolResult", toolName: refresh }));
	} finally { await writeFile(release, ""); await host.host.dispose(); await running; }
});

it.each(["取消登录", "重连", "更换配置并重载", "关闭会话"])("授权服务器未回复时，%s 取消 MCP 请求并结清登录", async action => {
	const reached = Promise.withResolvers<void>();
	let url = "";
	let closed = false;
	const oauth = createServer((request, response) => {
		if (request.url === "/metadata") {
			reached.resolve();
			response.on("close", () => { closed = true; });
			return;
		}
		response.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${url}/resource"` });
		response.end();
	});
	url = await listen(oauth);
	await writeConfigs(temp.agentDir, { ...defaults, tools: { default_tools: [] } });
	await writeFile(mcpFile, JSON.stringify({ mcpServers: { fixture: { url: `${url}/mcp`, oauth: { authServerMetadataUrl: `${url}/metadata` } } } }));
	await host.host.start(temp.path);
	const login = send("/mcp login fixture");
	await reached.promise;
	if (action === "更换配置并重载") await saveMcp(await readMcp(), "{}");
	const finished = action === "更换配置并重载" ? reload() : action === "关闭会话" ? host.host.dispose() : action === "重连"
		? send("/mcp reconnect fixture") : dispatch({ action: "cancelLogin" });
	await finished;
	await expect.poll(() => closed, { timeout: 1000 }).toBe(true);
	await login;
	if (action !== "关闭会话") expect(snapshot().running).toBe(false);
}, 10_000);

it("配置编辑保留冲突检查，非法 JSON 可读取修复，不建立连接", async () => {
	const initial = await host.query({ query: "mcpConfig" }, null);
	expect(initial.content).toBeNull();
	const content = disabledConfig();
	await saveMcp(initial.content, content);
	expect(await host.query({ query: "mcpConfig" }, null)).toMatchObject({ content });
	for (const invalid of ["[]", '{"mcpServers":[]}', '{"mcpServers":{"bad":true}}', "", "{",
		'{"mcpServers":{"bad":{"url":"ftp://example.com"}}}',
		'{"mcpServers":{"bad":{"command":"node","timeout":0}}}',
		'{"mcpServers":{"a-b":{"command":"node"},"a_b":{"command":"node"}}}',
		'{"mcpServers":{"bad":{"url":"https://example.com","headers":{"Authorization":"one","authorization":"two"}}}}',
		'{"mcpServers":{"bad":{"url":"https://example.com","oauth":{"clientRegistration":["cimd"]}}}}',
	]) {
		await expect(saveMcp(content, invalid), invalid).rejects.toThrow();
		expect(await readMcp()).toBe(content);
	}
	await writeFile(mcpFile, "{");
	expect((await host.query({ query: "mcpConfig" }, null)).content).toBe("{");
	await expect(saveMcp(content, "{}")).rejects.toThrow();
	await saveMcp("{", "{}");
	expect(host.host.sessions.size).toBe(0);
});

it("同一脚本再次查询时不再列出服务已撤回的工具", async () => {
	await writeMcpFixture(temp.path, { reverseRefresh: true });
	await start("codemode");
	await script("检查工具撤回", `
		const before = await api("fixture");
		await tools.${refresh}({});
		const after = await api("fixture");
		return [before.includes("${probe}"), after.includes("${probe}")];
	`);
	expect(lastTool()?.content).toContain("[true,false]");
});

it("连续变更目录时晚到的旧响应不能重新发布已撤回工具", async () => {
	await writeMcpFixture(temp.path, { reverseRefresh: true });
	await start("direct", false);
	await invoke("刷新服务", refresh);
	expect(lastTool()?.content).toContain("refreshed");
	expect(active()).toEqual(["read"]);
	expect(declared()).toEqual(["read"]);
});
