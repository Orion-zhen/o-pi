import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	createAgentSessionFromServices, createAgentSessionServices, createAgentSessionRuntime,
	SessionManager, type AgentSessionRuntime, type ExtensionAPI, type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Type } from "typebox";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { localSession } from "../../../src/harness/extensions/session.ts";
import { createModeMcpExtension } from "../../../src/harness/extensions/mcp.ts";
import { writeMcpFixture } from "../../gui/helpers/mcp-fixture.ts";
import shellTools from "../../../src/harness/extensions/shell-tools.ts";
import { createHarnessExtensions } from "../../../src/harness/extensions/index.ts";
import type { ToolSelectionController } from "../../../src/harness/tool-defaults/controller.ts";
import { startModelServer } from "../../cli/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-tools-session-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let cwd: string;
let agentDir: string;
let runtime: AgentSessionRuntime | undefined;
let server: Awaited<ReturnType<typeof startModelServer>>;

beforeEach(async () => {
	setTestHome(temp.path);
	cwd = path.join(temp.path, "workspace");
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	await mkdir(cwd, { recursive: true });
	await mkdir(agentDir, { recursive: true });
	server = await startModelServer(() => ({ text: "done" }));
	await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({
		defaultProvider: "fixture", defaultModel: "test", defaultThinkingLevel: "off",
		defaultTools: ["read", "bash", "write"], codemode: { mode: "on" },
		compaction: { enabled: false }, retry: { enabled: false },
	}));
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
		baseUrl: server.url, api: "openai-completions", apiKey: "fixture",
		models: [{ id: "test", name: "Test", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	} } }));
});

afterEach(async () => {
	await runtime?.dispose();
	runtime = undefined;
	await server.close();
});

async function start({ file, tools, fixture }: { file?: string; tools?: string[]; fixture?: ExtensionFactory } = {}) {
	await runtime?.dispose();
	let controller: ToolSelectionController | undefined;
	runtime = await createAgentSessionRuntime(async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
		const services = await createAgentSessionServices({
			cwd, agentDir,
			resourceLoaderOptions: {
				noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
				extensionFactories: [
					...createHarnessExtensions({
						tools: { bindController: value => { controller = value; } }, startup: tools === undefined ? {} : { tools },
					}).filter(({ name }) => ["codemode", "tool-search", "cmd-slash-tools"].includes(name)),
					...(fixture ? [{ name: "fixture", factory: fixture }] : []),
				],
			},
		});
		expect(services.resourceLoader.getExtensions().errors).toEqual([]);
		return {
			...await createAgentSessionFromServices({ services, sessionManager, ...(tools ? { tools } : {}), ...(sessionStartEvent ? { sessionStartEvent } : {}) }),
			services, diagnostics: services.diagnostics,
		};
	}, { cwd, agentDir, sessionManager: file ? SessionManager.open(file) : SessionManager.create(cwd) });
	await runtime.session.bindExtensions({ mode: "print" });
	if (!controller) throw new Error("工具选择未绑定");
	return { session: runtime.session, controller };
}

function registerOrdinaryTool(pi: ExtensionAPI): void {
	pi.registerTool({ name: "ordinary", label: "Ordinary", description: "Ordinary", parameters: Type.Object({}),
		async execute() { return { content: [], details: {} }; } });
}

function selected(controller: ToolSelectionController): string[] {
	return controller.listTools().filter((tool) => tool.enabled).map((tool) => tool.name);
}

function requestedTools(): string[] {
	return server.requests.at(-1)?.tools?.map((tool) => tool.function.name) ?? [];
}

describe("工具选择与 SDK 状态", () => {
	it.skipIf(process.platform !== "win32")("Windows 从工具面板启用 PowerShell 后向模型声明", async () => {
		const { session, controller } = await start({ fixture: pi => shellTools(pi, localSession().bind(pi).shell) });
		expect(controller.listTools().find((tool) => tool.name === "powershell")).toMatchObject({ available: true, enabled: false });
		controller.set("powershell", true);
		await session.prompt("查询工具");
		expect(requestedTools()).toContain("powershell");
	});

	it.skipIf(process.platform !== "win32")("导航到首次请求前的节点保留手动选择的 Bash", async () => {
		const file = path.join(agentDir, "settings.json");
		const { defaultTools: _defaults, ...settings } = JSON.parse(await readFile(file, "utf8"));
		await writeFile(file, JSON.stringify(settings));
		const { session, controller } = await start({ fixture: pi => shellTools(pi, localSession().bind(pi).shell) });
		const beforeRequest = session.sessionManager.getLeafId();
		if (!beforeRequest) throw new Error("缺少会话起始节点");
		await session.prompt("使用默认工具");
		expect(requestedTools()).toContain("powershell");
		expect(requestedTools()).not.toContain("bash");
		controller.set("powershell", false);
		controller.set("bash", true);
		await session.navigateTree(beforeRequest, { summarize: false });
		await session.prompt("使用手动选择的工具");
		expect(requestedTools()).toContain("bash");
		expect(requestedTools()).not.toContain("powershell");
	});

	it("恢复会话时 MCP 参数变为仅脚本可用，不会沿用旧的直接声明", async () => {
		const fixturePath = await writeMcpFixture(cwd);
		await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { fixture: {
			command: process.execPath, args: [fixturePath], exposure: "direct",
		} } }));
		const fixture = createModeMcpExtension(localSession().mcp);
		const name = "mcp__fixture__probe";
		let host = await start({ fixture });
		await host.session.prompt("使用直接工具");
		expect(requestedTools()).toContain(name);
		const file = host.session.sessionFile;
		if (!file) throw new Error("缺少会话文件");
		await writeMcpFixture(cwd, { scriptOnly: true });
		host = await start({ file, fixture });
		await expect.poll(() => host.controller.listTools().find(tool => tool.name === name)).toMatchObject({ available: false, enabled: false });
		await host.session.prompt("使用恢复的工具选择");
		expect(requestedTools()).not.toContain(name);
	});

	it("CLI 显式指定工具时替换配置中的默认工具", async () => {
		const { session } = await start({ tools: ["bash"] });
		await session.prompt("使用显式工具选择");
		expect(requestedTools()).toEqual(["bash"]);
	});

	it.each(["settings", "CLI"])("%s 排除搜索后，重载保留排除项和会话选择", async (source) => {
		const file = path.join(agentDir, "settings.json");
		const settings = JSON.parse(await readFile(file, "utf8"));
		const defaults = source === "CLI" ? ["read", "tool_search"] : ["read", "-tool_search"];
		await writeFile(file, JSON.stringify({ ...settings, defaultTools: defaults }));
		const { session, controller } = await start({
			...(source === "CLI" && { tools: ["-tool_search"] }),
			fixture(pi) {
				pi.registerTool({ name: "fixture", label: "Fixture", description: "Fixture", exposure: "deferred", parameters: Type.Object({}),
					async execute() { return { content: [], details: {} }; } });
			},
		});
		controller.set("write", true);
		await session.prompt("使用显式排除");
		expect(requestedTools()).toEqual(["read", "write"]);
		await session.reload();
		await session.prompt("重载后继续");
		expect(requestedTools()).toEqual(["read", "write"]);
	});

	it("首次请求前重载保留选择，不启用重新注册的普通扩展工具", async () => {
		const { session, controller } = await start({ fixture: registerOrdinaryTool });
		controller.set("bash", false);
		await session.reload();
		await session.prompt("沿用当前选择");
		expect(requestedTools()).toEqual(["read", "write"]);
	});

	it("恢复空工具分支时不启用新安装的普通工具，但允许手动选择", async () => {
		let host = await start({ tools: ["-tool_search"] });
		for (const name of selected(host.controller)) host.controller.set(name, false);
		await host.session.prompt("不用工具");
		expect(requestedTools()).toEqual([]);
		const file = host.session.sessionFile;
		if (!file) throw new Error("缺少会话文件");
		host = await start({ file, tools: ["-tool_search"], fixture: registerOrdinaryTool });
		await host.session.prompt("继续不用工具");
		expect(requestedTools()).toEqual([]);
		host.controller.set("ordinary", true);
		await host.session.prompt("使用新工具");
		expect(requestedTools()).toEqual(["ordinary"]);
	});

	it("保存 codemode 为默认值后，新会话使用脚本入口，恢复旧会话仍使用分支选择", async () => {
		let host = await start();
		host.controller.set("bash", false);
		host.controller.set("codemode", true);
		await host.controller.persistDefaults();
		host.controller.set("codemode", false);
		await host.session.prompt("保存分支选择");
		expect(requestedTools()).toEqual(["read", "write"]);
		const systems = host.session.messages.filter(message => message.role === "system");
		const file = host.session.sessionFile;
		if (!file) throw new Error("缺少会话文件");
		host = await start();
		await host.session.prompt("使用全局默认值");
		expect(requestedTools()).toEqual(["codemode"]);
		host = await start({ file });
		await host.session.prompt("继续旧会话");
		expect(requestedTools()).toEqual(["read", "write"]);
		expect(host.session.messages.filter(message => message.role === "system")).toEqual(systems);
	});

	it("在 codemode 中修改选择会更新脚本目录，退出后使用当前选择直接调用", async () => {
		const { session, controller } = await start();
		const prompt = () => getCurrentSystemPrompt(session.messages.filter(message => message.role === "system"));
		controller.set("codemode", true);
		await session.prompt("脚本调用");
		expect(requestedTools()).toEqual(["codemode"]);
		expect(prompt()).toContain("read(args:");
		controller.set("read", false);
		await session.prompt("更新脚本目录");
		const updated = prompt();
		expect(updated).not.toContain("read(args:");
		expect(updated).toContain("write(args:");
		controller.set("codemode", false);
		await session.prompt("恢复直接调用");
		expect(requestedTools()).toEqual(["bash", "write"]);
	});

	it("重开忽略未发送的选择，切回旧分支恢复该分支的工具", async () => {
		let host = await start();
		host.controller.set("codemode", true);
		await host.session.prompt("脚本分支");
		const leaf = host.session.sessionManager.getLeafId();
		const file = host.session.sessionFile;
		if (!leaf || !file) throw new Error("缺少分支或会话文件");
		host.controller.set("codemode", false);
		host = await start({ file });
		await host.session.prompt("恢复脚本分支");
		expect(requestedTools()).toEqual(["codemode"]);
		host.controller.set("codemode", false);
		await host.session.prompt("直接调用分支");
		expect(requestedTools()).toEqual(["read", "bash", "write"]);
		await host.session.navigateTree(leaf, { summarize: false });
		await host.session.prompt("回到脚本分支");
		expect(requestedTools()).toEqual(["codemode"]);
	});
});
