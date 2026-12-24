import { useHostHome, disableBackground, sessionFile, writeModel } from "../fixtures.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { createCanvas } from "@napi-rs/canvas";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeMcpFixture } from "../../helpers/mcp-fixture.ts";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { startModelServer, type ModelResponse } from "../../helpers/model-server.ts";
import { currentSession } from "../current-session.ts";
import { replayEvents } from "../read-snapshot.ts";

const temp = useHostHome("opi-mcp-discovery-");
let model: Awaited<ReturnType<typeof startModelServer>>;
let client: ReturnType<AppHost["createClient"]>;
let responses: ModelResponse[];
beforeEach(async () => {
	responses = [];
	model = await startModelServer(() => responses.shift() ?? { text: "completed" });
});
afterEach(async () => {
	try { await client?.host.dispose(); }
	finally { await model.close(); }
});

const { dispatch, snapshot, send, toggle, reload } = currentSession(() => client);
const search = (query: string) => ({ tool: "tool_search", args: { query } });
const script = (code: string) => ({ tool: "codemode", args: { code } });
function ask(text: string, ...calls: ModelResponse[]) {
	responses.push(...calls);
	return send(text);
}

function start() {
	client = new AppHost().createClient();
	return client.host.start(temp.path);
}

const name = (tool: string) => `mcp__fixture__${tool}`;
const alpha = name("alpha");
const waitForAlpha = () => expect.poll(() => snapshot().tools.some(t => t.name === alpha)).toBe(true);
const declarations = (i = -1) => model.requests.at(i)?.tools?.map(t => t.function.name) ?? [];
const result = (i = -1) => model.requests.at(i)?.messages.findLast(m => m.role === "tool")?.content;

async function open({ defaults = [], extensions, image, trusted = false, tools = ["alpha", "beta", "gamma"] }: { defaults?: string[]; extensions?: string[]; image?: string; trusted?: boolean; tools?: string[] } = {}) {
	const agent = temp.agentDir, fixture = path.join(temp.path, "records.mjs");
	await disableBackground(agent);
	await writeConfigs(agent, {
		resources: { default_project_trust: trusted ? "always" : "never" },
		model: { default_provider: "fixture", default_model: "test" },
		tools: { default_tools: defaults, extensions },
		session: { compaction: { enabled: false } },
	});
	await writeModel(agent, model.url, "fixture", { models: [{ id: "test", input: ["text", "image"] }] });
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
	await start();
}

it("搜索无匹配时不声明无关工具", async () => {
	await open();
	await ask("查找天气工具", search("weather"));
	expect(declarations(1)).toEqual(["tool_search"]);
	expect(result(1)).toContain("No matching tools");
});

it("显式禁用搜索且没有脚本入口时，延迟服务只提示一次不可用", async () => {
	await open({ defaults: ["read"], extensions: ["-builtin:tool-search"] });
	await send("读取项目");
	await send("继续");
	expect(declarations()).toEqual(["read"]);
	const notices = replayEvents(client).findLast(event => event.type === "notices")?.value;
	expect(notices?.filter(n => n.text.includes("neither codemode nor tool_search"))).toHaveLength(1);
});

it("保留已加载工具，仅在仍有候选时声明搜索工具", async () => {
	await open();
	await ask("Inspect all records", { tool: "tool_search", args: { query: "alpha", limit: 1 } }, search("fixture"));
	expect(declarations(1)).toEqual(["tool_search", alpha]);
	expect(declarations(2).sort()).toEqual([alpha, name("beta"), name("gamma")]);
	expect(snapshot().modelTools.sort()).toEqual(declarations(2).sort());
	expect(JSON.stringify(model.requests[2]?.messages)).not.toContain("Discover MCP tools with tool_search");
});

it("脚本可搜索并调用其他服务，只有调用未就绪的服务时才等待", async () => {
	const project = path.join(temp.path, ".pi");
	const hold = path.join(temp.path, "hold");
	await mkdir(project);
	await writeFile(hold, "");
	const docs = await writeMcpFixture(temp.path);
	await writeFile(path.join(project, "mcp.json"), JSON.stringify({ mcpServers: {
		docs: { command: process.execPath, args: [docs] },
	} }));
	await open({ defaults: ["codemode"], trusted: true });
	const running = ask("查询文档并读取关联记录", script(`
		text(await api("docs"));
		text(await api({ query: "probe" }));
		text(await tools.mcp.docs.probe({}));
		text(await tools.mcp.fixture.alpha({}));
	`));
	try {
		await expect.poll(() => snapshot().liveTools[0]?.nestedCalls?.calls, { timeout: 5000 })
			.toMatchObject([{ name: "mcp__docs__probe", status: "ok" }, { name: alpha, status: "unfinished" }]);
	} finally { await rm(hold); await running; }
	expect(JSON.stringify(model.requests[0]?.messages)).toContain("mcp__fixture (connecting:");
	expect(result(1)).toContain("still connecting: mcp__fixture");
	expect(result(1)).toContain("MCP_RESULT_probe");
	expect(result(1)).toContain("record");
});

it.each(["失败", "取消"])("等待 MCP 目录时%s，释放调用并允许后续使用", async mode => {
	const hold = path.join(temp.path, "hold"), fail = path.join(temp.path, "fail");
	await writeFile(hold, "");
	await open({ defaults: ["codemode"] });
	const call = script("return await tools.mcp.fixture.alpha({});");
	const running = ask("等待服务", call);
	try {
		await expect.poll(() => snapshot().liveTools[0]?.nestedCalls?.calls, { timeout: 5000 })
			.toMatchObject([{ name: alpha, status: "unfinished" }]);
		if (mode === "取消") await dispatch({ action: "abort" });
		else await writeFile(fail, "");
	} finally { await rm(hold); await running; }
	if (mode === "失败") {
		expect(result(1)).toContain("catalog unavailable");
		await rm(fail);
		await send("/mcp reconnect fixture");
	} else expect(snapshot().liveTools).toEqual([]);
	await ask("再次使用", call);
	expect(result()).toContain("record");
});

it("脚本查询返回签名但不加载工具，嵌套调用保留文本结果", async () => {
	await open({ defaults: ["codemode"] });
	await ask("Inspect records", script(`return await api("${alpha}");`), script(`text(await tools.${alpha}({}));`));
	expect(result(1)).toContain(`${alpha}(args:`);
	expect(result(2)).toContain("record");
	for (const i of [0, 1, 2]) expect(declarations(i), `请求 ${i}`).toEqual(["codemode"]);
	await toggle("codemode", false);
	expect(snapshot().modelTools).toEqual(["tool_search"]);
});

it("脚本从 MCP 目录发现图片工具并向模型转交原图", async () => {
	const canvas = createCanvas(2, 2);
	canvas.getContext("2d").fillRect(0, 0, 2, 2);
	const image = canvas.toBuffer("image/png").toString("base64");
	await open({ defaults: ["codemode"], image, tools: ["read_image"] });
	await ask("Read image", script('return await api("fixture")'), script(`const r = await tools.${name("read_image")}({path:${JSON.stringify(path.join(temp.path, "sample.png"))}}); for (const b of r.content) if (b.type === "image") image(b);`));
	expect(JSON.stringify(model.requests[0]?.messages)).toContain("mcp__fixture");
	expect(result(1)).toContain(`${name("read_image")}(args:`);
	expect(JSON.stringify(model.requests[2]?.messages)).toContain(`data:image/png;base64,${image}`);
	for (const i of [0, 1, 2]) expect(declarations(i), `请求 ${i}`).toEqual(["codemode"]);
});

async function withPendingReload(check: () => Promise<void>) {
	const hold = path.join(temp.path, "hold");
	await writeFile(hold, "");
	try {
		await reload();
		await check();
	} finally { await rm(hold); }
}

it("模型目录刷新中断后重试重载，保留尚未发现的 MCP 工具", async () => {
	await open({ tools: ["alpha"] });
	await ask("加载 alpha", search("alpha"));
	expect(declarations()).toEqual([alpha]);
	await withPendingReload(async () => {
		const auth = path.join(temp.agentDir, "auth.json");
		await writeFile(auth, "[]");
		await expect(reload()).rejects.toThrow(/credential store read failed/i);
		await rm(auth);
		await reload();
	});
	await waitForAlpha();
	expect(snapshot().modelTools).toEqual([alpha]);
});

it("迟到的目录恢复当前分支已加载的工具，重连撤回后不再声明或执行", async () => {
	await open({ tools: ["alpha"] });
	await ask("加载 alpha", search("alpha"));
	expect(declarations()).toEqual([alpha]);
	await withPendingReload(async () => {
		await send("不等待尚未就绪的间接服务");
		expect(declarations()).toEqual(["tool_search"]);
	});
	await expect.poll(() => snapshot().modelTools).toEqual([alpha]);
	await ask("服务已就绪", { tool: alpha, args: {} });
	expect(declarations()).toEqual([alpha]);
	expect(result()).toContain("record");
	await writeFile(path.join(temp.path, "offers.json"), "[]");
	await send("/mcp reconnect fixture");
	expect(snapshot().tools.some(t => t.name === alpha)).toBe(false);
	expect(snapshot().modelTools).toEqual([]);
	await ask("历史声明不能调用撤回的工具", { tool: alpha, args: {} });
	expect(declarations()).toEqual([]);
	expect(result()).not.toContain("record");
});

it("普通模式连接失败后隐藏搜索入口，重连后可重新搜索", async () => {
	const fail = path.join(temp.path, "fail");
	await writeFile(fail, "");
	await open();
	await expect.poll(() => snapshot().modelTools).toEqual([]);
	await rm(fail);
	await send("/mcp reconnect fixture");
	await ask("查找 alpha", search("alpha"));
	expect(declarations(0)).toEqual(["tool_search"]);
	expect(declarations(1)).toEqual(["tool_search", alpha]);
	expect(result(1)).toContain(alpha);
});

it("服务未提供任何候选时，已完成发现的命名空间不再触发搜索", async () => {
	await open({ tools: [] });
	await send("/mcp reconnect fixture");
	await send("检查空目录");
	expect(declarations()).toEqual([]);
	expect(JSON.stringify(model.requests.at(-1)?.messages)).not.toContain("Discover MCP tools with tool_search");
});

it("服务开关按叶节点恢复，面板与下一次请求一致", async () => {
	await open({ tools: ["alpha"] });
	await ask("加载 alpha", search("alpha"));
	const enabled = snapshot().leafId;
	await dispatch({ action: "mcpServers", names: ["fixture"], enabled: false });
	await toggle("read", true);
	await send("关闭服务");
	const disabled = snapshot().leafId;
	if (!enabled || !disabled) throw new Error("缺少分支节点");
	for (const [entryId, expected] of [[enabled, [alpha]], [disabled, ["read"]]] as const) {
		const published: string[][] = [];
		const unsubscribe = client.subscribe(event => {
			if (event.type === "snapshot" && event.value?.leafId === entryId) published.push(event.value.modelTools);
		});
		try { await dispatch({ action: "navigate", entryId, summary: { kind: "none" } }); }
		finally { unsubscribe(); }
		expect(published).toEqual([expected]);
		expect(snapshot().modelTools).toEqual(expected);
		await send("核对分支声明");
		expect(declarations()).toEqual(expected);
	}
	await dispatch({ action: "mcpServers", names: ["fixture"], enabled: true });
	await reload();
	await expect.poll(() => snapshot().modelTools).toEqual(["tool_search", "read"]);
	await dispatch({ action: "persistTools" });
	expect(JSON.parse(await readFile(path.join(temp.agentDir, "configs/tools.jsonc"), "utf8")).default_tools).toEqual(["read"]);
});

async function directOverride() {
	await mkdir(path.join(temp.path, ".pi"));
	await writeFile(path.join(temp.path, ".pi/mcp.json"), JSON.stringify({ mcpServers: { fixture: { exposure: "direct" } } }));
}

it("迟到的直接工具主动发布新声明，不改变普通工具默认值", async () => {
	const hold = path.join(temp.path, "hold");
	await writeFile(hold, "");
	await directOverride();
	await open({ trusted: true, tools: ["alpha"] });
	expect(snapshot()).toMatchObject({ modelTools: [], toolDefaultsChanged: false });
	const published: (boolean | null)[] = [];
	const unsubscribe = client.subscribe(event => {
		if (event.type === "snapshot" && event.value?.modelTools.includes(alpha)) published.push(event.value.toolDefaultsChanged);
	});
	try {
		await rm(hold);
		await expect.poll(() => published.length).toBeGreaterThan(0);
		expect(new Set(published)).toEqual(new Set([false]));
	} finally { unsubscribe(); }
});

it.each([false, true])("项目 MCP 覆盖只在信任时生效：trusted=%s", async trusted => {
	await directOverride();
	await open({ trusted, tools: ["alpha"] });
	await send("读取按信任范围合并的目录");
	expect(declarations(0)).toEqual(trusted ? [alpha] : ["tool_search"]);
});

it("替换配置并重载会先释放旧 stdio 进程，关闭会话释放新进程", async () => {
	await open({ tools: ["alpha"] });
	await waitForAlpha();
	const pidFile = path.join(temp.path, "server-pid");
	const first = Number(await readFile(pidFile, "utf8"));
	const original = await readFile(path.join(temp.agentDir, "mcp.json"), "utf8");
	const { fixture } = JSON.parse(original).mcpServers;
	const content = JSON.stringify({ mcpServers: { replacement: { ...fixture, exposure: "direct" } } });
	await bindRequests(client).global.dispatch({ action: "saveMcpConfig", original, content });
	await reload();
	await send("读取替换后的服务");
	expect(declarations()).toEqual(["mcp__replacement__alpha"]);
	const second = Number(await readFile(pidFile, "utf8"));
	expect(second).not.toBe(first);
	expect(() => process.kill(first, 0)).toThrowError(expect.objectContaining({ code: "ESRCH" }));
	await client.host.dispose();
	expect(() => process.kill(second, 0)).toThrowError(expect.objectContaining({ code: "ESRCH" }));
});

it("重载和切换分支时，未完成发现的服务遵循当前分支开关", async () => {
	await open({ tools: ["alpha"] });
	await waitForAlpha();
	await send("可搜索的分支");
	const enabled = snapshot().leafId;
	if (!enabled) throw new Error("缺少分支");
	await dispatch({ action: "mcpServers", names: ["fixture"], enabled: false });
	await withPendingReload(async () => {
		await send("服务已关闭");
		expect(declarations()).toEqual([]);
		expect(JSON.stringify(model.requests.at(-1)?.messages)).not.toContain("Discover MCP tools with tool_search");
		await dispatch({ action: "navigate", entryId: enabled, summary: { kind: "none" } });
		expect(snapshot().modelTools).toEqual(["tool_search"]);
	});
});

it.each(["追加", "替换"])("重载后%s工具选择，只有保留原选择时才恢复迟到的 MCP 工具", async mode => {
	await open({ tools: ["alpha"] });
	await toggle("read", true);
	await ask("加载 alpha", search("alpha"));
	expect(declarations()).toEqual(["read", alpha]);
	await withPendingReload(async () => {
		if (mode === "追加") await toggle("write", true);
		else await toggle("read", false);
	});
	await waitForAlpha();
	await send("使用新选择");
	const expected = mode === "追加" ? [alpha, "read", "write"] : ["tool_search"];
	expect(snapshot().modelTools.toSorted()).toEqual(expected);
	expect(declarations().toSorted()).toEqual(expected);
});

it("首轮等待直接服务后，脚本目录包含工具且模型只声明脚本", async () => {
	await directOverride();
	await open({ defaults: ["codemode"], trusted: true, tools: ["alpha"] });
	await send("使用脚本");
	expect(declarations(0)).toEqual(["codemode"]);
	expect(JSON.stringify(model.requests[0]?.messages)).toContain("mcp__fixture");
});

it("从空工具分支重开时忽略新默认值，首次请求前重载保留手动选择", async () => {
	await open({ tools: [] });
	await send("/mcp reconnect fixture");
	await send("保存空选择");
	expect(declarations()).toEqual([]);
	const file = sessionFile(client);
	await toggle("read", true);
	await dispatch({ action: "persistTools" });
	await client.host.dispose();
	await start();
	await send("/mcp reconnect fixture");
	expect(snapshot().modelTools).toEqual(["read"]);
	await toggle("write", true);
	await reload();
	await send("/mcp reconnect fixture");
	await send("使用尚未发出的选择");
	expect(declarations()).toEqual(["read", "write"]);
	await bindRequests(client).global.dispatch({ action: "openSession", path: file });
	await send("/mcp reconnect fixture");
	expect(snapshot().modelTools).toEqual([]);
	await send("恢复空选择");
	expect(declarations()).toEqual([]);
});

it("直接工具重载后变为脚本专用，旧声明不能绕过新 schema", async () => {
	await open({ tools: [] });
	const fixture = await writeMcpFixture(temp.path);
	await writeFile(path.join(temp.agentDir, "mcp.json"), JSON.stringify({ mcpServers: { fixture: {
		command: process.execPath, args: [fixture], exposure: "direct", toolExposure: { refresh: "hidden" },
	} } }));
	await reload();
	await send("使用直接工具");
	expect(declarations()).toEqual([name("probe")]);
	await writeMcpFixture(temp.path, { scriptOnly: true });
	await reload();
	await ask("历史工具仅能从脚本调用", { tool: name("probe"), args: {} });
	expect(declarations()).toEqual([]);
	expect(result()).not.toContain("MCP_RESULT_probe");
	expect(snapshot().modelTools).toEqual([]);
	await toggle("codemode", true);
	await ask("改为脚本调用", script('text(await api("fixture")); text(await tools.mcp__fixture__probe({}));'));
	expect(result()).toContain("MCP_RESULT_probe");
	expect(result()).not.toContain(name("refresh"));
});

it("普通调用只转交长文本首尾，脚本可读取完整内容且不包含私有元数据", async () => {
	process.env.TMPDIR = process.env.TMP = process.env.TEMP = temp.path;
	await open({ tools: ["large"] });
	await ask("读取长文本", search("large"), { tool: name("large"), args: {} });
	expect(result()).toContain("START");
	expect(result()).toContain("END");
	expect(result()).toContain("Full output:");
	expect(result()).not.toContain("MIDDLE");
	await toggle("codemode", true);
	await ask("读取中间字段", script('const r = await tools.mcp__fixture__large({}); text([r.content[0].text.slice(15005, 15011), "_meta" in r]);'));
	expect(result()).toContain('["MIDDLE",false]');
});
