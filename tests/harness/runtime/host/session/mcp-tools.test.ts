import { writeConfigs } from "../../../../helpers/configs.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { deferred } from "../../../../helpers/async.ts";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHost } from "../../../../../src/harness/runtime/host/host.ts";
import type { AppClient } from "../../../../../src/harness/runtime/host/client.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../../helpers/lifecycle.ts";
import { startModelServer, type ModelResponse, type ModelRequest } from "../../../../helpers/model-server.ts";
import { readSnapshot } from "../read-snapshot.ts";
import { prompt } from "../../../../helpers/session-fixture.ts";
import { writeMcpFixture } from "../../../../helpers/mcp-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";

const temp = useTempDir("opi-gui-mcp-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let host: AppClient;
let model: Awaited<ReturnType<typeof startModelServer>>;
let response: ModelResponse;
let chatRequests: ModelRequest[];
let agentDir: string;
let mcpFile: string;
let fixture: string;
const probe = "mcp__fixture__probe";
const refresh = "mcp__fixture__refresh";
const tool = () => readSnapshot(host).tools.find((tool) => tool.name === probe);

beforeEach(async () => {
	setTestHome(temp.path);
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	await mkdir(path.join(agentDir, "configs"), { recursive: true });
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	response = { text: "done" };
	chatRequests = [];
	model = await startModelServer((request) => {
		if (!Array.isArray(request.messages)) return { text: "" };
		chatRequests.push(request);
		const lastUser = request.messages.findLastIndex((message) => message.role === "user");
		return request.messages.slice(lastUser + 1).some((message) => message.role === "tool") ? { text: "done" } : response;
	});
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
		baseUrl: model.url, api: "openai-completions", apiKey: "fixture",
		models: [{ id: "test", name: "Test", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	} } }));
	fixture = await writeMcpFixture(temp.path);
	mcpFile = path.join(agentDir, "mcp.json");
	host = new AppHost().createClient();
});
afterEach(async () => { await host?.host.dispose(); await model?.close(); });

async function start(exposure: string, codemode = true, servers = ["fixture"]) {
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "fixture", default_model: "test", retry: { enabled: false } },
		tools: { default_tools: codemode ? ["codemode"] : ["read"] },
		session: { compaction: { enabled: false } },
	});
	await writeFile(mcpFile, JSON.stringify({ mcpServers: Object.fromEntries(servers.map((name) => [name, { command: process.execPath, args: [fixture], exposure }])) }));
	await host.host.start(temp.path);
	await expect.poll(() => readSnapshot(host).tools.find((tool) => tool.mcp)).toMatchObject({ enabled: true, callable: true });
}

it("预览和首次请求使用同一份脚本目录，未信任项目不能重新启用内置工具", async () => {
	const settings = { default_tools: ["codemode", "read"], extensions: ["!builtin:*", "+builtin:codemode"] };
	const project = path.join(temp.path, ".pi");
	await mkdir(project);
	await writeConfigs(project, { tools: { extensions: ["+builtin:tool-search", "-builtin:codemode"] } });
	await writeConfigs(agentDir, { resources: { default_project_trust: "never" }, model: { default_provider: "fixture", default_model: "test" }, tools: settings });
	await host.host.start(temp.path);
	expect(readSnapshot(host).tools.some(t => t.name === "tool_search")).toBe(false);
	expect(readSnapshot(host).modelTools).toEqual(["codemode"]);
	let preview = "";
	host.subscribe(event => { if (event.type === "panel" && event.panel.kind === "system") preview = event.panel.text; });
	await dispatchCurrent(host, { action: "view", view: "system" });
	expect(preview).toContain("read(args:");
	response = { tool: "codemode", args: { code: 'text(await api("read"));' } };
	await dispatchCurrent(host, prompt("查看脚本目录"));
	const first = chatRequests[0];
	expect(first?.tools?.map(t => t.function.name)).toEqual(["codemode"]);
	expect(first?.messages[0]?.content).toBe(preview);
	expect(chatRequests.at(-1)?.messages.findLast(m => m.role === "tool")?.content).toContain("read(args:");
	await writeConfigs(agentDir, { tools: { ...settings, extensions: ["-builtin:codemode"] } });
	await dispatchCurrent(host, { action: "reload" });
	const reloaded = readSnapshot(host);
	expect(reloaded.tools.some(t => t.name === "codemode")).toBe(false);
	expect(reloaded.tools.some(t => t.name === "tool_search")).toBe(true);
	expect(reloaded.modelTools).toEqual(["read"]);
});

it("禁用 MCP 后，内置预设替换当前选择并用于模型请求，不改写用户默认值", async () => {
	const settingsFile = path.join(agentDir, "configs/tools.jsonc");
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" }, model: { default_provider: "fixture", default_model: "test", retry: { enabled: false } },
		tools: { default_tools: ["read"], extensions: ["-builtin:mcp"] }, session: { compaction: { enabled: false } },
	});
	await host.host.start(temp.path);
	const original = await readFile(settingsFile, "utf8");
	expect(readSnapshot(host).tools.some((tool) => tool.mcp)).toBe(false);
	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: true });
	expect(readSnapshot(host).toolPreset).toBeNull();
	const offline = [process.platform === "win32" ? "powershell" : "bash", "edit", "find", "grep", "read", "skill", "write"];
	for (const [preset, expected] of [
		["vanilla", [...offline, "websearch", "webfetch"]],
		["web-chat", ["websearch", "webfetch"]],
		["offline", offline],
		["no-tools", []],
	] as const) {
		await dispatchCurrent(host, { action: "toolPreset", preset });
		const snapshot = readSnapshot(host);
		expect(snapshot.toolPreset).toBe(preset);
		expect(snapshot.tools.filter((tool) => tool.enabled).map((tool) => tool.name).sort()).toEqual([...expected].sort());
		await dispatchCurrent(host, prompt(`使用 ${preset} 预设`));
		expect((chatRequests.at(-1)?.tools ?? []).map((tool) => tool.function.name).sort()).toEqual([...expected].sort());
	}
	expect(await readFile(settingsFile, "utf8")).toBe(original);
});

it.each(["deferred", "direct"])("%s 工具在切换内置预设后保留选择，不参与预设匹配", async (exposure) => {
	await start(exposure, false);
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: false });
	const choices = () => readSnapshot(host).tools.filter((tool) => tool.mcp)
		.map(({ name, enabled, available }) => ({ name, enabled, available }));
	const original = choices();
	for (const preset of ["vanilla", "web-chat", "offline", "no-tools"] as const) {
		await dispatchCurrent(host, { action: "toolPreset", preset });
		expect(readSnapshot(host).toolPreset).toBe(preset);
		expect(choices()).toEqual(original);
	}
	expect(readSnapshot(host).tools.filter((tool) => !tool.mcp && tool.name !== "tool_search").every((tool) => !tool.enabled)).toBe(true);
	expect(readSnapshot(host).modelTools).not.toContain(probe);
	expect(readSnapshot(host).modelTools).toContain(exposure === "direct" ? refresh : "tool_search");
	await dispatchCurrent(host, { action: "tool", name: "read", enabled: true });
	expect(readSnapshot(host).toolPreset).toBeNull();
});

it.each(["deferred", "direct"])("%s 服务总开关保留单工具选择和排列，批量关闭隔离搜索和调用", async (exposure) => {
	await start(exposure, false, ["fixture", "other"]);
	const original = await readFile(mcpFile, "utf8");
	await expect.poll(() => readSnapshot(host).tools.filter((tool) => tool.mcpServer)).toHaveLength(4);
	const names = () => readSnapshot(host).tools.map((tool) => tool.name);
	const originalOrder = names();
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: false });
	await dispatchCurrent(host, { action: "mcpServers", names: ["fixture"], enabled: false });
	await dispatchCurrent(host, { action: "mcpServers", names: ["fixture", "other"], enabled: false });
	expect(readSnapshot(host).tools.filter((tool) => tool.mcpServer).every((tool) => !tool.enabled && !tool.callable && !tool.available)).toBe(true);
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	expect(names()).toEqual(originalOrder);
	response = { tool: probe, args: {} };
	await dispatchCurrent(host, prompt("旧上下文不能绕过总开关"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).not.toContain("MCP_RESULT_probe");
	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: true });
	response = { tool: "codemode", args: { code: 'text(await api({query:"MCP_VISIBILITY"})); text(await tools.mcp__fixture__refresh({}));' } };
	await dispatchCurrent(host, prompt("脚本不能发现或调用关闭的服务工具"));
	const result = JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"));
	expect(result).toContain("nothing matches");
	expect(result).not.toContain("MCP_RESULT_refresh");
	await dispatchCurrent(host, { action: "mcpServers", names: ["fixture", "other"], enabled: true });
	expect(tool()).toMatchObject({ available: true, enabled: false });
	expect(readSnapshot(host).tools.find((tool) => tool.name === refresh)).toMatchObject({ enabled: true, callable: true });
	expect(names()).toEqual(originalOrder);
	response = { tool: "codemode", args: { code: `text(await tools.${refresh}({}));` } };
	await dispatchCurrent(host, prompt("恢复后调用"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("MCP_RESULT_refresh");
	expect(await readFile(mcpFile, "utf8")).toBe(original);
});

it("direct 工具参数无法直接声明时，只能从脚本发现和调用", async () => {
	await writeMcpFixture(temp.path, { scriptOnly: true });
	await start("direct", false);
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	await dispatchCurrent(host, prompt("普通模式"));
	const declared = chatRequests[0]?.tools?.map(tool => tool.function.name);
	expect(declared).not.toContain(probe);
	expect(declared).not.toContain("tool_search");
	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: true });
	response = { tool: "codemode", args: { code: 'text(await api("fixture")); text(await tools.mcp__fixture__probe({}));' } };
	await dispatchCurrent(host, prompt("脚本模式"));
	const result = JSON.stringify(chatRequests.at(-1)?.messages.findLast(message => message.role === "tool"));
	expect(result).toContain("$vectorSearch");
	expect(result).toContain("MCP_RESULT_probe");
});

const resources = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];
it("共享资源独立于服务工具开关，关闭后不可搜索调用，重载保留选择", async () => {
	await writeMcpFixture(temp.path, { resources: true });
	await start("codemode");
	await expect.poll(() => readSnapshot(host).tools.filter((tool) => resources.includes(tool.name))).toHaveLength(3);
	await dispatchCurrent(host, { action: "mcpServers", names: ["fixture"], enabled: false });
	response = { tool: "codemode", args: { code: 'text(await tools.list_mcp_resources({})); text(await tools.read_mcp_resource({server:"fixture",uri:"fixture://document"}));' } };
	await dispatchCurrent(host, prompt("独立资源入口仍可使用"));
	const result = JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"));
	expect(result).toContain("fixture://document");
	expect(result).toContain("RESOURCE_RESULT");
	const originalOrder = readSnapshot(host).tools.map((tool) => tool.name);
	for (const name of resources) await dispatchCurrent(host, { action: "tool", name, enabled: false });
	expect(readSnapshot(host).tools.map((tool) => tool.name)).toEqual(originalOrder);
	response = { tool: "codemode", args: { code: 'text(await api({query:"resources"})); text(await tools.read_mcp_resource({server:"fixture",uri:"fixture://document"}));' } };
	await dispatchCurrent(host, prompt("资源关闭后不可搜索和调用"));
	const hidden = JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"));
	expect(hidden).toContain("nothing matches");
	expect(hidden).not.toContain("RESOURCE_RESULT");
	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: false });
	await dispatchCurrent(host, { action: "reload" });
	await expect.poll(() => readSnapshot(host).tools.filter((tool) => resources.includes(tool.name))).toHaveLength(3);
	expect(readSnapshot(host).tools.filter((tool) => resources.includes(tool.name)).every((tool) => !tool.enabled && !tool.callable)).toBe(true);
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	await dispatchCurrent(host, { action: "tool", name: "read_mcp_resource", enabled: true });
	expect(readSnapshot(host).modelTools).toContain("tool_search");
	expect(readSnapshot(host).modelTools).not.toContain("read_mcp_resource");
	response = { tool: "tool_search", args: { query: "read_mcp_resource", limit: 1 } };
	await dispatchCurrent(host, prompt("搜索加载重新开启的资源工具"));
	expect(readSnapshot(host).modelTools).toContain("read_mcp_resource");
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	response = { tool: "read_mcp_resource", args: { server: "fixture", uri: "fixture://document" } };
	await dispatchCurrent(host, prompt("单独恢复资源读取"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("RESOURCE_RESULT");
	expect(readSnapshot(host).tools.find((tool) => tool.name === "list_mcp_resources")).toMatchObject({ enabled: false });
});

it("仅提供资源的服务无需专属工具即可读取资源", async () => {
	await writeMcpFixture(temp.path, { resourceOnly: true });
	await start("codemode");
	await expect.poll(() => readSnapshot(host).tools.filter((tool) => resources.includes(tool.name))).toHaveLength(3);
	expect(readSnapshot(host).tools.some((tool) => tool.mcpServer)).toBe(false);
	response = { tool: "codemode", args: { code: 'text(await tools.read_mcp_resource({server:"fixture",uri:"fixture://document"}));' } };
	await dispatchCurrent(host, prompt("读取服务资源"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("RESOURCE_RESULT");
});

it.each(["codemode", "codemode-deferred", "deferred", "direct"])("%s 工具关闭后不声明、不被搜索发现，重新启用恢复调用", async (exposure) => {
	await start(exposure);
	const original = await readFile(mcpFile, "utf8");
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: false });
	await dispatchCurrent(host, { action: "tool", name: refresh, enabled: false });
	expect(tool()).toMatchObject({ mcp: true, enabled: false, callable: false });
	response = { tool: "codemode", args: { code: 'return await api({namespace:"fixture"});' } };
	await dispatchCurrent(host, prompt("搜索已关闭的 MCP 工具"));
	const request = chatRequests[0];
	expect(JSON.stringify(request?.tools)).not.toContain(probe);
	expect(JSON.stringify(request?.messages)).not.toContain("mcp__fixture");
	const result = chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool");
	expect(JSON.stringify(result)).toContain("no namespace named");
	expect(JSON.stringify(result)).not.toContain(probe);
	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: false });
	await dispatchCurrent(host, { action: "tool", name: "tool_search", enabled: true });
	expect(readSnapshot(host).tools.find((tool) => tool.name === "tool_search")).toMatchObject({ available: false, enabled: false });
	response = { text: "done" };
	await dispatchCurrent(host, prompt("没有候选工具时不能启用搜索"));
	expect(chatRequests.at(-1)?.tools?.map((tool) => tool.function.name) ?? []).not.toContain("tool_search");
	expect(tool()).toMatchObject({ enabled: false, callable: false });
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: true });
	if (exposure !== "direct") {
		expect(readSnapshot(host).modelTools).not.toContain(probe);
		expect(readSnapshot(host).modelTools).toContain("tool_search");
		response = { tool: "tool_search", args: { query: "MCP_VISIBILITY_probe", limit: 1 } };
		await dispatchCurrent(host, prompt("重新勾选的延迟工具仍通过搜索加载"));
	}
	expect(readSnapshot(host).modelTools).toContain(probe);
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	response = { tool: probe, args: {} };
	await dispatchCurrent(host, prompt("普通模式直接调用已加载的工具"));
	expect(chatRequests.at(-1)?.tools?.some((tool) => tool.function.name === probe)).toBe(true);
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("MCP_RESULT_probe");
	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: true });
	expect(tool()).toMatchObject({ enabled: true, callable: true });
	response = { tool: "codemode", args: { code: `text(await tools.${probe}({}));` } };
	await dispatchCurrent(host, prompt("调用重新启用的工具"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("MCP_RESULT_probe");
	expect(await readFile(mcpFile, "utf8")).toBe(original);
});

it("服务和单工具选择在刷新、重载和分支恢复后保留，新会话独立", async () => {
	await start("codemode");
	await dispatchCurrent(host, prompt("建立会话"));
	const firstId = readSnapshot(host).sessionId;
	const originalLeaf = readSnapshot(host).leafId;
	const originalDescription = tool()?.description;
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: false });
	response = { tool: "codemode", args: { code: `text(await tools.${refresh}({}));` } };
	await dispatchCurrent(host, prompt("刷新服务工具列表"));
	await expect.poll(() => tool()?.description).not.toBe(originalDescription);
	expect(tool()).toMatchObject({ enabled: false, callable: false });
	await expect.poll(() => readSnapshot(host).tools.find((tool) => tool.name === "mcp__fixture__extra")).toMatchObject({ enabled: true });
	await dispatchCurrent(host, { action: "mcpServers", names: ["fixture"], enabled: false });
	const disabledLeaf = readSnapshot(host).leafId;
	if (!originalLeaf || !disabledLeaf) throw new Error("缺少分支节点");
	await dispatchCurrent(host, { action: "reload" });
	await expect.poll(tool).toMatchObject({ available: false, enabled: false, callable: false });
	await dispatchCurrent(host, { action: "navigate", entryId: originalLeaf, summarize: false });
	await expect.poll(tool).toMatchObject({ enabled: true, callable: true });
	await dispatchCurrent(host, { action: "navigate", entryId: disabledLeaf, summarize: false });
	await expect.poll(tool).toMatchObject({ available: false, enabled: false, callable: false });
	await dispatchCurrent(host, { action: "new" });
	await expect.poll(tool).toMatchObject({ enabled: true, callable: true });
	await host.dispatch({ action: "openSession", id: firstId }, null);
	await expect.poll(tool).toMatchObject({ available: false, enabled: false, callable: false });
	const file = host.selected?.file;
	if (!file) throw new Error("缺少会话文件");
	await host.host.dispose();
	host = new AppHost().createClient();
	await host.host.start(temp.path);
	await host.dispatch({ action: "openSession", path: file }, null);
	await expect.poll(tool).toMatchObject({ available: false, enabled: false, callable: false });
	await dispatchCurrent(host, { action: "mcpServers", names: ["fixture"], enabled: true });
	expect(tool()).toMatchObject({ available: true, enabled: false, callable: false });
	expect(readSnapshot(host).tools.find((tool) => tool.name === refresh)).toMatchObject({ enabled: true, callable: true });
	const original = await readFile(mcpFile, "utf8");
	const content = JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture], enabled: false } } });
	await host.dispatch({ action: "saveMcpConfig", original, content }, null);
	expect(readSnapshot(host).tools.find((tool) => tool.name === refresh)).toMatchObject({ enabled: true });
	await dispatchCurrent(host, { action: "reload" });
	expect(tool()).toBeUndefined();
});

it.each(["response", "compaction"])("%s 期间扩展重载被拒绝，不丢失 MCP 选择和控制", async (operation) => {
	await start("direct", false);
	await dispatchCurrent(host, prompt("建立会话"));
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: false });
	response = { text: "done", chunks: ["first", "last"], intervalMs: 200 };
	await dispatchCurrent(host, { action: "settings", changes: { "compaction.keep_recent_tokens": 1 } });
	const running = dispatchCurrent(host, operation === "response" ? prompt("保持响应") : { action: "compact", instructions: "" });
	try {
		await expect.poll(() => readSnapshot(host)).toMatchObject(operation === "response" ? { streaming: true } : { compacting: { kind: "compaction" } });
		await expect(dispatchCurrent(host, { action: "reload" })).rejects.toThrow("等待当前操作结束");
		expect(tool()).toMatchObject({ enabled: false, callable: false, available: true });
	} finally { await running; }
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: true });
	response = { tool: probe, args: {} };
	await dispatchCurrent(host, prompt("被拒绝的重载后继续调用"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("MCP_RESULT_probe");
});

it("配置重载失败保留原工具和全部上次生效的配置", async () => {
	await start("direct", false);
	const previous = readSnapshot(host);
	await writeConfigs(agentDir, { session: { images: { block_images: true } } });
	await writeFile(path.join(agentDir, "configs/tools.jsonc"), "{invalid");
	await expect(dispatchCurrent(host, { action: "reload" })).rejects.toThrow("tools");
	expect(readSnapshot(host).settings).toEqual(previous.settings);
	response = { tool: probe, args: {} };
	await dispatchCurrent(host, prompt("重载失败后继续调用"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast(message => message.role === "tool"))).toContain("MCP_RESULT_probe");
});

it("重载期间可重放工具列表，禁用 MCP 后移除工具，重新启用后可调用", async () => {
	await start("direct", false);
	const previous = readSnapshot(host);
	expect(previous.modelTools).toContain(probe);
	const file = path.join(agentDir, "configs/tools.jsonc");
	const original = await readFile(file, "utf8");
	const content = JSON.stringify({ ...JSON.parse(original), extensions: ["-builtin:mcp"] });
	const settings = host.selected?.execution?.runtime.services.settingsManager;
	if (!settings) throw new Error("缺少会话设置");
	const entered = deferred<void>(), release = deferred<void>();
	const reload = settings.reload.bind(settings);
	vi.spyOn(settings, "reload").mockImplementationOnce(async () => { entered.resolve(); await release.promise; await reload(); });
	await writeFile(file, content);
	const loading = dispatchCurrent(host, { action: "reload" });
	try {
		await Promise.race([entered.promise, loading.then(() => { throw new Error("重载未等待设置"); })]);
		const during = readSnapshot(host);
		expect(during.tools).toEqual(previous.tools);
		expect(during.modelTools).toEqual(previous.modelTools);
	} finally { release.resolve(); await loading; }
	expect(tool()).toBeUndefined();
	await dispatchCurrent(host, prompt("重载后不再有 MCP 服务"));
	expect(chatRequests[0]?.tools?.map(tool => tool.function.name)).not.toContain(probe);
	await writeFile(file, original);
	await dispatchCurrent(host, { action: "reload" });
	await expect.poll(tool).toMatchObject({ enabled: true, callable: true });
	response = { tool: probe, args: {} };
	await dispatchCurrent(host, prompt("调用重新启用的工具"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast(message => message.role === "tool"))).toContain("MCP_RESULT_probe");
});

it.each(["codemode", "deferred"])("普通模式搜索 %s MCP 工具并直接调用，切换模式不改变加载选择", async (exposure) => {
	await start(exposure, false);
	const original = await readFile(mcpFile, "utf8");
	const active = () => readSnapshot(host).modelTools;
	expect(active()).toContain("tool_search");
	expect(active()).not.toContain("codemode");
	const initialTools = active();
	response = { tool: "tool_search", args: { query: "MCP_VISIBILITY_probe", limit: 1 } };
	await dispatchCurrent(host, prompt("查找探测工具"));
	expect(chatRequests[0]?.tools?.map((tool) => tool.function.name)).toEqual(initialTools);
	expect(initialTools).not.toContain(probe);
	expect(JSON.stringify(chatRequests[0]?.messages)).toContain("mcp__fixture");
	expect(JSON.stringify(chatRequests[0]?.messages)).not.toContain("codemode scripts");
	expect(active()).toContain(probe);
	expect(chatRequests.at(-1)?.tools?.some((tool) => tool.function.name === probe)).toBe(true);
	response = { tool: probe, args: {} };
	await dispatchCurrent(host, prompt("直接调用已加载工具"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("MCP_RESULT_probe");

	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: true });
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	response = { tool: "codemode", args: { code: 'return await api("fixture");' } };
	await dispatchCurrent(host, prompt("脚本搜索包含已加载和未加载工具"));
	const discovery = chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool");
	expect(JSON.stringify(discovery)).toContain("MCP_VISIBILITY_NAMESPACE");
	expect(JSON.stringify(discovery)).toContain(probe);
	expect(JSON.stringify(discovery)).toContain(refresh);
	const scriptedTools = chatRequests.at(-1)?.tools?.map((tool) => tool.function.name) ?? [];
	expect(scriptedTools).toContain("codemode");
	expect(scriptedTools).not.toContain("tool_search");
	await dispatchCurrent(host, { action: "tool", name: "codemode", enabled: false });
	expect(readSnapshot(host).modelTools).toEqual([...initialTools, probe]);
	await dispatchCurrent(host, { action: "reload" });
	response = { tool: probe, args: {} };
	const callRestored = async () => {
		await expect.poll(() => readSnapshot(host).modelTools).toContain(probe);
		await dispatchCurrent(host, prompt("直接调用恢复的工具"));
		expect(chatRequests.at(-1)?.tools?.map((tool) => tool.function.name)).toContain(probe);
		expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("MCP_RESULT_probe");
	};
	// 发起普通模式请求后，SDK 才把本轮工具选择写入可恢复的历史。
	await callRestored();
	const file = host.selected?.file;
	if (!file) throw new Error("缺少会话文件");
	await host.host.dispose();
	host = new AppHost().createClient();
	await host.host.start(temp.path);
	await host.dispatch({ action: "openSession", path: file }, null);
	await callRestored();
	expect(await readFile(mcpFile, "utf8")).toBe(original);
});

async function gatedRefresh(codemode: boolean) {
	const entered = path.join(temp.path, "refresh-started"), release = path.join(temp.path, "refresh-release");
	fixture = await writeMcpFixture(temp.path, { holdRefresh: { entered, release } });
	await start("direct", codemode);
	return { entered, release };
}

it("父脚本仍在运行时保存子调用耗时，完成并重载后仍可查看", async () => {
	const { release } = await gatedRefresh(true);
	response = { tool: "codemode", args: { code: `await tools.${probe}({}); await tools.${refresh}({}); text("done");` } };
	const task = dispatchCurrent(host, prompt("查看子调用耗时"));
	try {
		await expect.poll(() => readSnapshot(host).liveTools[0]?.nestedCalls?.calls.find(call => call.name === probe))
			.toMatchObject({ status: "ok", durationMs: expect.any(Number) });
		const { messages, liveTools } = readSnapshot(host);
		const reply = messages.findLast(message => message.role === "assistant");
		expect(liveTools).toHaveLength(1);
		expect(reply?.content).toContainEqual(expect.objectContaining({ type: "toolCall", name: "codemode", id: liveTools[0]?.toolCallId }));
	} finally { await writeFile(release, ""); await task; }
	expect(readSnapshot(host).liveTools).toEqual([]);
	const complete = readSnapshot(host).messages.find((message) => message.role === "toolResult" && message.toolName === "codemode");
	expect(complete).toMatchObject({ durationMs: expect.any(Number), nestedCalls: { calls: expect.arrayContaining([expect.objectContaining({ name: probe, durationMs: expect.any(Number) })]) } });
	await dispatchCurrent(host, { action: "reload" });
	expect(readSnapshot(host).messages.find((message) => message.role === "toolResult" && message.toolName === "codemode")).toEqual(complete);
});

it("脚本模式阻止模型绕过脚本直接调用 MCP，嵌套调用仍可执行", async () => {
	await start("direct");
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: false });
	await dispatchCurrent(host, prompt("建立不含 probe 的目录"));
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: true });
	response = { tool: probe, args: {} };
	await dispatchCurrent(host, prompt("旧上下文请求直接调用"));
	expect(readSnapshot(host).modelTools).toEqual(chatRequests.at(-1)?.tools?.map(tool => tool.function.name));
	const blocked = chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool");
	expect(JSON.stringify(blocked)).toContain("Codemode is active");
	expect(JSON.stringify(blocked)).not.toContain("MCP_RESULT_probe");
	response = { tool: "codemode", args: { code: `text(await tools.${probe}({}));` } };
	await dispatchCurrent(host, prompt("通过脚本执行"));
	expect(JSON.stringify(chatRequests.at(-1)?.messages.findLast((message) => message.role === "tool"))).toContain("MCP_RESULT_probe");
});

it("普通模式的搜索入口在全部加载、隐藏和恢复后自动更新", async () => {
	await start("codemode", false);
	response = { tool: "tool_search", args: { query: "MCP_VISIBILITY" } };
	await dispatchCurrent(host, prompt("加载全部 MCP 工具"));
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	await dispatchCurrent(host, { action: "tool", name: probe, enabled: false });
	await dispatchCurrent(host, { action: "tool", name: refresh, enabled: false });
	expect(readSnapshot(host).modelTools).not.toContain("tool_search");
	await dispatchCurrent(host, { action: "new" });
	await expect.poll(() => readSnapshot(host).modelTools).toContain("tool_search");
	expect(readSnapshot(host).modelTools).not.toContain("codemode");
});

it("关闭宿主先等待活动工具完成取消并落盘，再关闭内置服务", async () => {
	const { entered, release } = await gatedRefresh(false);
	const session = host.selected?.execution?.runtime.session, file = host.selected?.file;
	if (!session || !file) throw new Error("缺少活动会话");
	let settled = false, resultAtShutdown: string | undefined;
	session.agent.subscribe(event => { if (event.type === "tool_execution_end" && event.toolName === refresh) settled = true; });
	const close = session.bindings.close.bind(session.bindings);
	vi.spyOn(session.bindings, "close").mockImplementation(async reason => {
		if (reason === "quit" && settled) resultAtShutdown = await readFile(file, "utf8");
		return close(reason);
	});
	response = { tool: refresh, args: {} };
	const running = dispatchCurrent(host, prompt("等待退出"));
	try {
		await expect.poll(() => readFile(entered, "utf8").catch(() => "")).toBe("started");
		await host.host.dispose();
		await running;
		expect(resultAtShutdown?.split("\n").filter(Boolean).map(line => JSON.parse(line).message)).toContainEqual(expect.objectContaining({ role: "toolResult", toolName: refresh }));
	} finally { await writeFile(release, ""); await host.host.dispose(); await running; }
});

it.each(["取消登录", "重连", "更换配置并重载", "关闭会话"])("授权服务器未回复时，%s 取消 MCP 请求并结清登录", async action => {
	const reached = deferred<void>();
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
	try {
		await new Promise<void>((resolve) => oauth.listen(0, "127.0.0.1", resolve));
		const address = oauth.address();
		if (!address || typeof address === "string") throw new Error("缺少 OAuth 测试地址");
		url = `http://127.0.0.1:${address.port}`;
		await writeConfigs(agentDir, {
			resources: { default_project_trust: "never" },
			tools: { default_tools: [] },
			model: { default_provider: "fixture", default_model: "test" },
		});
		await writeFile(mcpFile, JSON.stringify({ mcpServers: { fixture: { url: `${url}/mcp`, oauth: { authServerMetadataUrl: `${url}/metadata` } } } }));
		await host.host.start(temp.path);
		const login = dispatchCurrent(host, prompt("/mcp login fixture"));
		await reached.promise;
		if (action === "更换配置并重载") await host.dispatch({ action: "saveMcpConfig", original: await readFile(mcpFile, "utf8"), content: "{}" }, null);
		const finished = action === "更换配置并重载" ? dispatchCurrent(host, { action: "reload" }) : action === "关闭会话" ? host.host.dispose() : action === "重连"
			? dispatchCurrent(host, prompt("/mcp reconnect fixture")) : dispatchCurrent(host, { action: "cancelLogin" });
		await finished;
		await expect.poll(() => closed, { timeout: 1000 }).toBe(true);
		await login;
		if (action !== "关闭会话") expect(readSnapshot(host).running).toBe(false);
	} finally {
		oauth.closeAllConnections();
		await new Promise<void>((resolve, reject) => oauth.close((error) => error ? reject(error) : resolve()));
	}
}, 10_000);

it("配置编辑保留冲突检查，非法 JSON 可读取修复，不建立连接", async () => {
	const initial = await host.query({ query: "mcpConfig" }, null);
	expect(initial.content).toBeNull();
	const content = JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture], enabled: false } } });
	await host.dispatch({ action: "saveMcpConfig", original: initial.content, content }, null);
	expect(await host.query({ query: "mcpConfig" }, null)).toMatchObject({ content });
	for (const invalid of ["[]", '{"mcpServers":[]}', '{"mcpServers":{"bad":true}}', "", "{",
		'{"mcpServers":{"bad":{"url":"ftp://example.com"}}}',
		'{"mcpServers":{"bad":{"command":"node","timeout":0}}}',
		'{"mcpServers":{"a-b":{"command":"node"},"a_b":{"command":"node"}}}',
		'{"mcpServers":{"bad":{"url":"https://example.com","headers":{"Authorization":"one","authorization":"two"}}}}',
		'{"mcpServers":{"bad":{"url":"https://example.com","oauth":{"clientRegistration":["cimd"]}}}}',
	]) {
		await expect(host.dispatch({ action: "saveMcpConfig", original: content, content: invalid }, null)).rejects.toThrow();
		expect(await readFile(mcpFile, "utf8")).toBe(content);
	}
	await writeFile(mcpFile, "{");
	expect((await host.query({ query: "mcpConfig" }, null)).content).toBe("{");
	await expect(host.dispatch({ action: "saveMcpConfig", original: content, content: "{}" }, null)).rejects.toThrow();
	await host.dispatch({ action: "saveMcpConfig", original: "{", content: "{}" }, null);
	expect(host.host.sessions.size).toBe(0);
});

it("同一脚本再次查询时不再列出服务已撤回的工具", async () => {
	await writeMcpFixture(temp.path, { reverseRefresh: true });
	await start("codemode");
	response = { tool: "codemode", args: { code: `
		const before = await api("fixture");
		await tools.${refresh}({});
		const after = await api("fixture");
		return [before.includes("${probe}"), after.includes("${probe}")];
	` } };
	await dispatchCurrent(host, prompt("检查工具撤回"));
	expect(chatRequests.at(-1)?.messages.findLast(m => m.role === "tool")?.content).toContain("[true,false]");
});

it("连续变更目录时晚到的旧响应不能重新发布已撤回工具", async () => {
	await writeMcpFixture(temp.path, { reverseRefresh: true });
	await start("direct", false);
	response = { tool: refresh, args: {} };
	await dispatchCurrent(host, prompt("刷新服务"));
	expect(chatRequests.at(-1)?.messages.findLast(m => m.role === "tool")?.content).toContain("refreshed");
	expect(readSnapshot(host).modelTools).toEqual(["read"]);
	expect(chatRequests.at(-1)?.tools?.map(t => t.function.name)).toEqual(["read"]);
});
