import { writeConfigs } from "../../helpers/configs.ts";
import { createCanvas } from "@napi-rs/canvas";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeMcpFixture } from "../../helpers/mcp-fixture.ts";
import { AppHost } from "../../../src/host/app-host.ts";
import { startModelServer, type ModelResponse } from "../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";
import { readSnapshot, replayEvents } from "../read-snapshot.ts";

const temp = useTempDir("opi-mcp-discovery-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "TMPDIR", "TMP", "TEMP");
let model: Awaited<ReturnType<typeof startModelServer>>;
let gui: AppHost;
let responses: ModelResponse[];
beforeEach(async () => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	process.env.PI_OFFLINE = "1";
	responses = [];
	model = await startModelServer(() => responses.shift() ?? { text: "completed" });
	gui = new AppHost();
});
afterEach(async () => { await gui.dispose(); await model.close(); });

const name = (tool: string) => `mcp__fixture__${tool}`;
const declarations = (i: number) => model.requests.at(i)?.tools?.map(t => t.function.name) ?? [];
const result = (i: number) => model.requests.at(i)?.messages.findLast(m => m.role === "tool")?.content;

async function open({ defaults = [], extensions, image, trusted = false, tools = ["alpha", "beta", "gamma"] }: { defaults?: string[]; extensions?: string[]; image?: string; trusted?: boolean; tools?: string[] } = {}) {
	const agent = path.join(temp.path, "agent"), fixture = path.join(temp.path, "records.mjs");
	await mkdir(path.join(agent, "configs"), { recursive: true });
	for (const config of ["auto-title", "discord-presence"]) await writeFile(path.join(agent, "configs", `${config}.jsonc`), '{"enabled":false}');
	await writeConfigs(agent, {
		resources: { default_project_trust: trusted ? "always" : "never" },
		model: { default_provider: "fixture", default_model: "test" },
		tools: { default_tools: defaults, extensions },
		session: { compaction: { enabled: false } },
	});
	await writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", apiKey: "fixture", baseUrl: model.url, models: [{ id: "test", input: ["text", "image"] }] } } }), { mode: 0o600 });
	await writeFile(path.join(agent, "mcp.json"), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture], exposure: image ? "codemode" : "deferred" } } }));
	const offers = path.join(temp.path, "offers.json");
	if (image) await writeFile(path.join(temp.path, "sample.png"), Buffer.from(image, "base64"));
	await writeFile(offers, JSON.stringify(tools));
	await writeFile(fixture, `
		import { createInterface } from "node:readline";
		import { existsSync, readFileSync, writeFileSync } from "node:fs";
		writeFileSync(${JSON.stringify(path.join(temp.path, "server-pid"))}, String(process.pid));
		for await (const line of createInterface({input:process.stdin})) {
			const r = JSON.parse(line); if (!("id" in r)) continue;
			let result;
			switch (r.method) {
				case "initialize": result = {protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"records",version:"1"}}; break;
				case "ping": result = {}; break;
				case "tools/list": while (existsSync(${JSON.stringify(path.join(temp.path, "hold"))})) await new Promise(r => setTimeout(r, 10));
					if (existsSync(${JSON.stringify(path.join(temp.path, "fail"))})) {
						process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:r.id,error:{code:-32603,message:"catalog unavailable"}})+"\\n");
						continue;
					}
					result = {tools:JSON.parse(readFileSync(${JSON.stringify(offers)}, "utf8")).map(name => ({name,description:"Inspect fixture records.",inputSchema:${JSON.stringify(image ? { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false } : { type: "object", properties: {} })}}))}; break;
				case "tools/call":
					if (r.params.name === "large") {
						result = { content: [{type:"text",text:"START"+"a".repeat(15000)+"MIDDLE"+"z".repeat(15000)+"END"}], _meta:{private:true} };
						break;
					}
					result = {content:[${image ? ' { type:"image", data:readFileSync(r.params.arguments.path).toString("base64"), mimeType:"image/png" }' : '{ type:"text", text:"record" }'}]}; break;
				default: throw Error(r.method);
			}
			process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:r.id,result})+"\\n");
		}
	`);
	const client = gui.createClient();
	await gui.start(temp.path);
	return client;
}

it("搜索无匹配时不声明无关工具", async () => {
	const client = await open();
	responses.push({ tool: "tool_search", args: { query: "weather" } });
	await dispatchCurrent(client, prompt("查找天气工具"));
	expect(declarations(1)).toEqual(["tool_search"]);
	expect(result(1)).toContain("No matching tools");
});

it("显式禁用搜索且没有脚本入口时，延迟服务只提示一次不可用", async () => {
	const client = await open({ defaults: ["read"], extensions: ["-builtin:tool-search"] });
	await dispatchCurrent(client, prompt("读取项目"));
	await dispatchCurrent(client, prompt("继续"));
	expect(declarations(-1)).toEqual(["read"]);
	const notices = replayEvents(client).findLast(event => event.type === "notices")?.value;
	expect(notices?.filter(n => n.text.includes("neither codemode nor tool_search"))).toHaveLength(1);
});

it("保留已加载工具，仅在仍有候选时声明搜索工具", async () => {
	const client = await open();
	responses.push({ tool: "tool_search", args: { query: "alpha", limit: 1 } }, { tool: "tool_search", args: { query: "fixture" } });
	await dispatchCurrent(client, prompt("Inspect all records"));
	expect(declarations(1)).toEqual(["tool_search", name("alpha")]);
	expect(declarations(2).sort()).toEqual([name("alpha"), name("beta"), name("gamma")]);
	expect(readSnapshot(client).modelTools.sort()).toEqual(declarations(2).sort());
	expect(JSON.stringify(model.requests[2]?.messages)).not.toContain("Discover MCP tools with tool_search");
});

it("脚本可搜索并调用其他服务，只有调用未就绪的服务时才等待", async () => {
	const project = path.join(temp.path, ".pi"), hold = path.join(temp.path, "hold");
	await mkdir(project);
	await writeFile(hold, "");
	const docs = await writeMcpFixture(temp.path);
	await writeFile(path.join(project, "mcp.json"), JSON.stringify({ mcpServers: {
		docs: { command: process.execPath, args: [docs] },
	} }));
	const client = await open({ defaults: ["codemode"], trusted: true });
	responses.push({ tool: "codemode", args: { code: `
		text(await api("docs"));
		text(await api({ query: "probe" }));
		text(await tools.mcp.docs.probe({}));
		text(await tools.mcp.fixture.alpha({}));
	` } });
	const running = dispatchCurrent(client, prompt("查询文档并读取关联记录"));
	try {
		await expect.poll(() => readSnapshot(client).liveTools[0]?.nestedCalls?.calls, { timeout: 5000 })
			.toMatchObject([{ name: "mcp__docs__probe", status: "ok" }, { name: name("alpha"), status: "unfinished" }]);
	} finally { await rm(hold); await running; }
	expect(JSON.stringify(model.requests[0]?.messages)).toContain("mcp__fixture (connecting:");
	expect(result(1)).toContain("still connecting: mcp__fixture");
	expect(result(1)).toContain("MCP_RESULT_probe");
	expect(result(1)).toContain("record");
});

it.each(["失败", "取消"])("等待 MCP 目录时%s，释放调用并允许后续使用", async mode => {
	const hold = path.join(temp.path, "hold"), fail = path.join(temp.path, "fail");
	await writeFile(hold, "");
	const client = await open({ defaults: ["codemode"] });
	const call = { tool: "codemode", args: { code: "return await tools.mcp.fixture.alpha({});" } };
	responses.push(call);
	const running = dispatchCurrent(client, prompt("等待服务"));
	try {
		await expect.poll(() => readSnapshot(client).liveTools[0]?.nestedCalls?.calls, { timeout: 5000 })
			.toMatchObject([{ name: name("alpha"), status: "unfinished" }]);
		if (mode === "取消") await dispatchCurrent(client, { action: "abort" });
		else await writeFile(fail, "");
	} finally { await rm(hold); await running; }
	if (mode === "失败") {
		expect(result(1)).toContain("catalog unavailable");
		await rm(fail);
		await dispatchCurrent(client, prompt("/mcp reconnect fixture"));
	} else expect(readSnapshot(client).liveTools).toEqual([]);
	responses.push(call);
	await dispatchCurrent(client, prompt("再次使用"));
	expect(result(-1)).toContain("record");
});

it("脚本查询返回签名但不加载工具，嵌套调用保留文本结果", async () => {
	const client = await open({ defaults: ["codemode"] });
	responses.push({ tool: "codemode", args: { code: `return await api("${name("alpha")}");` } }, { tool: "codemode", args: { code: `text(await tools.${name("alpha")}({}));` } });
	await dispatchCurrent(client, prompt("Inspect records"));
	expect(result(1)).toContain(`${name("alpha")}(args:`);
	expect(result(2)).toContain("record");
	for (const i of [0, 1, 2]) expect(declarations(i)).toEqual(["codemode"]);
	await dispatchCurrent(client, { action: "tool", name: "codemode", enabled: false });
	expect(readSnapshot(client).modelTools).toEqual(["tool_search"]);
});

it("脚本从 MCP 目录发现图片工具并向模型转交原图", async () => {
	const canvas = createCanvas(2, 2);
	canvas.getContext("2d").fillRect(0, 0, 2, 2);
	const image = canvas.toBuffer("image/png").toString("base64");
	const client = await open({ defaults: ["codemode"], image, tools: ["read_image"] });
	responses.push({ tool: "codemode", args: { code: 'return await api("fixture")' } }, { tool: "codemode", args: { code: `const r = await tools.${name("read_image")}({path:${JSON.stringify(path.join(temp.path, "sample.png"))}}); for (const b of r.content) if (b.type === "image") image(b);` } });
	await dispatchCurrent(client, prompt("Read image"));
	expect(JSON.stringify(model.requests[0]?.messages)).toContain("mcp__fixture");
	expect(result(1)).toContain(`${name("read_image")}(args:`);
	expect(JSON.stringify(model.requests[2]?.messages)).toContain(`data:image/png;base64,${image}`);
	for (const i of [0, 1, 2]) expect(declarations(i)).toEqual(["codemode"]);
});

it("迟到的目录恢复当前分支已加载的工具，重连撤回后不再声明或执行", async () => {
	const alpha = name("alpha");
	const client = await open({ tools: ["alpha"] });
	responses.push({ tool: "tool_search", args: { query: "alpha" } });
	await dispatchCurrent(client, prompt("加载 alpha"));
	expect(declarations(-1)).toEqual([alpha]);
	const hold = path.join(temp.path, "hold");
	await writeFile(hold, "");
	try {
		await dispatchCurrent(client, { action: "reload" });
		await dispatchCurrent(client, prompt("不等待尚未就绪的间接服务"));
		expect(declarations(-1)).toEqual(["tool_search"]);
	} finally { await rm(hold); }
	await expect.poll(() => readSnapshot(client).modelTools).toEqual([alpha]);
	responses.push({ tool: alpha, args: {} });
	await dispatchCurrent(client, prompt("服务已就绪"));
	expect(declarations(-1)).toEqual([alpha]);
	expect(result(-1)).toContain("record");
	await writeFile(path.join(temp.path, "offers.json"), "[]");
	await dispatchCurrent(client, prompt("/mcp reconnect fixture"));
	expect(readSnapshot(client).tools.some(t => t.name === alpha)).toBe(false);
	expect(readSnapshot(client).modelTools).toEqual([]);
	responses.push({ tool: alpha, args: {} });
	await dispatchCurrent(client, prompt("历史声明不能调用撤回的工具"));
	expect(declarations(-1)).toEqual([]);
	expect(result(-1)).not.toContain("record");
});

it("普通模式连接失败后隐藏搜索入口，重连后可重新搜索", async () => {
	const fail = path.join(temp.path, "fail");
	await writeFile(fail, "");
	const client = await open();
	await expect.poll(() => readSnapshot(client).modelTools).toEqual([]);
	await rm(fail);
	await dispatchCurrent(client, prompt("/mcp reconnect fixture"));
	responses.push({ tool: "tool_search", args: { query: "alpha" } });
	await dispatchCurrent(client, prompt("查找 alpha"));
	expect(declarations(0)).toEqual(["tool_search"]);
	expect(declarations(1)).toEqual(["tool_search", name("alpha")]);
	expect(result(1)).toContain(name("alpha"));
});

it("服务未提供任何候选时，已完成发现的命名空间不再触发搜索", async () => {
	const client = await open({ tools: [] });
	await dispatchCurrent(client, prompt("/mcp reconnect fixture"));
	await dispatchCurrent(client, prompt("检查空目录"));
	expect(declarations(-1)).toEqual([]);
	expect(JSON.stringify(model.requests.at(-1)?.messages)).not.toContain("Discover MCP tools with tool_search");
});

it("服务开关按叶节点恢复，面板与下一次请求一致", async () => {
	const client = await open({ tools: ["alpha"] });
	responses.push({ tool: "tool_search", args: { query: "alpha" } });
	await dispatchCurrent(client, prompt("加载 alpha"));
	const enabled = readSnapshot(client).leafId;
	await dispatchCurrent(client, { action: "mcpServers", names: ["fixture"], enabled: false });
	await dispatchCurrent(client, prompt("关闭服务"));
	const disabled = readSnapshot(client).leafId;
	if (!enabled || !disabled) throw new Error("缺少分支节点");
	for (const [entryId, expected] of [[enabled, [name("alpha")]], [disabled, []]] as const) {
		await dispatchCurrent(client, { action: "navigate", entryId, summarize: false });
		expect(readSnapshot(client).modelTools).toEqual(expected);
		await dispatchCurrent(client, prompt("核对分支声明"));
		expect(declarations(-1)).toEqual(expected);
	}
	await dispatchCurrent(client, { action: "mcpServers", names: ["fixture"], enabled: true });
	await dispatchCurrent(client, { action: "tool", name: "read", enabled: true });
	await dispatchCurrent(client, { action: "reload" });
	await expect.poll(() => readSnapshot(client).modelTools).toEqual(["tool_search", "read"]);
	await dispatchCurrent(client, { action: "persistTools" });
	expect(JSON.parse(await readFile(path.join(temp.path, "agent/configs/tools.jsonc"), "utf8")).default_tools).toEqual(["read"]);
});

it.each([false, true])("项目 MCP 覆盖只在信任时生效：trusted=%s", async trusted => {
	await mkdir(path.join(temp.path, ".pi"));
	await writeFile(path.join(temp.path, ".pi/mcp.json"), JSON.stringify({ mcpServers: { fixture: { exposure: "direct" } } }));
	const client = await open({ trusted, tools: ["alpha"] });
	await dispatchCurrent(client, prompt("读取按信任范围合并的目录"));
	expect(declarations(0)).toEqual(trusted ? [name("alpha")] : ["tool_search"]);
});

it("替换配置并重载会先释放旧 stdio 进程，关闭会话释放新进程", async () => {
	const client = await open({ tools: ["alpha"] });
	await expect.poll(() => readSnapshot(client).tools.some(t => t.name === name("alpha"))).toBe(true);
	const pidFile = path.join(temp.path, "server-pid");
	const first = Number(await readFile(pidFile, "utf8"));
	const original = await readFile(path.join(temp.path, "agent/mcp.json"), "utf8");
	const { fixture } = JSON.parse(original).mcpServers;
	await client.dispatch({ action: "saveMcpConfig", original, content: JSON.stringify({ mcpServers: { replacement: { ...fixture, exposure: "direct" } } }) }, null);
	await dispatchCurrent(client, { action: "reload" });
	await dispatchCurrent(client, prompt("读取替换后的服务"));
	expect(declarations(-1)).toEqual(["mcp__replacement__alpha"]);
	const second = Number(await readFile(pidFile, "utf8"));
	expect(second).not.toBe(first);
	expect(() => process.kill(first, 0)).toThrowError(expect.objectContaining({ code: "ESRCH" }));
	await gui.dispose();
	expect(() => process.kill(second, 0)).toThrowError(expect.objectContaining({ code: "ESRCH" }));
});

it("重载和切换分支时，未完成发现的服务遵循当前分支开关", async () => {
	const client = await open({ tools: ["alpha"] });
	await expect.poll(() => readSnapshot(client).tools.some(t => t.name === name("alpha"))).toBe(true);
	await dispatchCurrent(client, prompt("可搜索的分支"));
	const enabled = readSnapshot(client).leafId;
	if (!enabled) throw new Error("缺少分支");
	await dispatchCurrent(client, { action: "mcpServers", names: ["fixture"], enabled: false });
	const hold = path.join(temp.path, "hold");
	await writeFile(hold, "");
	try {
		await dispatchCurrent(client, { action: "reload" });
		await dispatchCurrent(client, prompt("服务已关闭"));
		expect(declarations(-1)).toEqual([]);
		expect(JSON.stringify(model.requests.at(-1)?.messages)).not.toContain("Discover MCP tools with tool_search");
		await dispatchCurrent(client, { action: "navigate", entryId: enabled, summarize: false });
		expect(readSnapshot(client).modelTools).toEqual(["tool_search"]);
	} finally { await rm(hold); }
});

it("重载后替换原选择，迟到的 MCP 工具留在候选中", async () => {
	const client = await open({ tools: ["alpha"] });
	await dispatchCurrent(client, { action: "tool", name: "read", enabled: true });
	responses.push({ tool: "tool_search", args: { query: "alpha" } });
	await dispatchCurrent(client, prompt("加载 alpha"));
	expect(declarations(-1)).toEqual(["read", name("alpha")]);
	const hold = path.join(temp.path, "hold");
	await writeFile(hold, "");
	try {
		await dispatchCurrent(client, { action: "reload" });
		await dispatchCurrent(client, { action: "tool", name: "read", enabled: false });
	} finally { await rm(hold); }
	await expect.poll(() => readSnapshot(client).tools.some(t => t.name === name("alpha"))).toBe(true);
	await dispatchCurrent(client, prompt("使用新选择"));
	expect(declarations(-1)).toEqual(["tool_search"]);
});

it("首轮等待直接服务后，脚本目录包含工具且模型只声明脚本", async () => {
	await mkdir(path.join(temp.path, ".pi"));
	await writeFile(path.join(temp.path, ".pi/mcp.json"), JSON.stringify({ mcpServers: { fixture: { exposure: "direct" } } }));
	const client = await open({ defaults: ["codemode"], trusted: true, tools: ["alpha"] });
	await dispatchCurrent(client, prompt("使用脚本"));
	expect(declarations(0)).toEqual(["codemode"]);
	expect(JSON.stringify(model.requests[0]?.messages)).toContain("mcp__fixture");
});

it("从空工具分支重开时忽略新默认值，首次请求前重载保留手动选择", async () => {
	const client = await open({ tools: [] });
	await dispatchCurrent(client, prompt("/mcp reconnect fixture"));
	await dispatchCurrent(client, prompt("保存空选择"));
	expect(declarations(-1)).toEqual([]);
	const file = client.selected?.file;
	if (!file) throw new Error("缺少会话文件");
	await dispatchCurrent(client, { action: "tool", name: "read", enabled: true });
	await dispatchCurrent(client, { action: "persistTools" });
	await gui.dispose();
	gui = new AppHost();
	const resumed = gui.createClient();
	await gui.start(temp.path);
	await dispatchCurrent(resumed, prompt("/mcp reconnect fixture"));
	expect(readSnapshot(resumed).modelTools).toEqual(["read"]);
	await dispatchCurrent(resumed, { action: "tool", name: "write", enabled: true });
	await dispatchCurrent(resumed, { action: "reload" });
	await dispatchCurrent(resumed, prompt("/mcp reconnect fixture"));
	await dispatchCurrent(resumed, prompt("使用尚未发出的选择"));
	expect(declarations(-1)).toEqual(["read", "write"]);
	await resumed.dispatch({ action: "openSession", path: file }, null);
	await dispatchCurrent(resumed, prompt("/mcp reconnect fixture"));
	expect(readSnapshot(resumed).modelTools).toEqual([]);
	await dispatchCurrent(resumed, prompt("恢复空选择"));
	expect(declarations(-1)).toEqual([]);
});

it("直接工具重载后变为脚本专用，旧声明不能绕过新 schema", async () => {
	const client = await open({ tools: [] });
	const fixture = await writeMcpFixture(temp.path);
	await writeFile(path.join(temp.path, "agent/mcp.json"), JSON.stringify({ mcpServers: { fixture: {
		command: process.execPath, args: [fixture], exposure: "direct", toolExposure: { refresh: "hidden" },
	} } }));
	await dispatchCurrent(client, { action: "reload" });
	await dispatchCurrent(client, prompt("使用直接工具"));
	expect(declarations(-1)).toEqual([name("probe")]);
	await writeMcpFixture(temp.path, { scriptOnly: true });
	await dispatchCurrent(client, { action: "reload" });
	responses.push({ tool: name("probe"), args: {} });
	await dispatchCurrent(client, prompt("历史工具仅能从脚本调用"));
	expect(declarations(-1)).toEqual([]);
	expect(result(-1)).not.toContain("MCP_RESULT_probe");
	expect(readSnapshot(client).modelTools).toEqual([]);
	await dispatchCurrent(client, { action: "tool", name: "codemode", enabled: true });
	responses.push({ tool: "codemode", args: { code: 'text(await api("fixture")); text(await tools.mcp__fixture__probe({}));' } });
	await dispatchCurrent(client, prompt("改为脚本调用"));
	expect(result(-1)).toContain("MCP_RESULT_probe");
	expect(result(-1)).not.toContain(name("refresh"));
});

it("普通调用只转交长文本首尾，脚本可读取完整内容且不包含私有元数据", async () => {
	process.env.TMPDIR = process.env.TMP = process.env.TEMP = temp.path;
	const client = await open({ tools: ["large"] });
	responses.push({ tool: "tool_search", args: { query: "large" } }, { tool: name("large"), args: {} });
	await dispatchCurrent(client, prompt("读取长文本"));
	expect(result(-1)).toContain("START");
	expect(result(-1)).toContain("END");
	expect(result(-1)).toContain("Full output:");
	expect(result(-1)).not.toContain("MIDDLE");
	await dispatchCurrent(client, { action: "tool", name: "codemode", enabled: true });
	responses.push({ tool: "codemode", args: { code: 'const r = await tools.mcp__fixture__large({}); text([r.content[0].text.slice(15005, 15011), "_meta" in r]);' } });
	await dispatchCurrent(client, prompt("读取中间字段"));
	expect(result(-1)).toContain('["MIDDLE",false]');
});
