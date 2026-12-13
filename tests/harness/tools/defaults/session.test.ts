import { writeConfigs } from "../../../helpers/configs.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { findPowerShell } from "../../../../src/harness/platform/process/shell-config.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { openTestSession, type TestSession } from "../../../helpers/session.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { writeMcpFixture } from "../../../helpers/mcp-fixture.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-tools-session-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let cwd: string;
let agentDir: string;
let runtime: TestSession | undefined;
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
	await writeConfigs(agentDir, {
		model: { default_provider: "fixture", default_model: "test", default_thinking_level: "off", retry: { enabled: false } },
		tools: { default_tools: ["read", "bash", "write"] },
		session: { compaction: { enabled: false } },
	});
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

async function excludeSearch() {
	const file = path.join(agentDir, "configs/tools.jsonc");
	const settings = JSON.parse(await readFile(file, "utf8"));
	await writeFile(file, JSON.stringify({ ...settings, default_tools: ["read", "-tool_search"] }));
}

async function start(file?: string) {
	await runtime?.dispose();
	runtime = await openTestSession(file ? SessionManager.open(file) : SessionManager.create(cwd));
	return { session: runtime.session, reload: runtime.reload, controller: runtime.session.selection };
}

function selected(controller: TestSession["session"]["selection"]): string[] {
	return controller.snapshot().tools.filter((tool) => tool.enabled).map((tool) => tool.name);
}

function requestedTools(): string[] {
	return server.requests.at(-1)?.tools?.map((tool) => tool.function.name) ?? [];
}

describe("工具选择与分支状态", () => {
	it.runIf(findPowerShell())("从工具面板启用 PowerShell 后向模型声明", async () => {
		const { session, controller } = await start();
		expect(controller.snapshot().tools.find((tool) => tool.name === "powershell")).toMatchObject({ available: true, enabled: false });
		controller.set("powershell", true);
		await session.prompt("查询工具");
		expect(requestedTools()).toContain("powershell");
	});

	it.runIf(process.platform === "win32" && findPowerShell())("导航到首次请求前的节点保留手动选择的 Bash", async () => {
		const file = path.join(agentDir, "configs/tools.jsonc");
		const { default_tools: _defaults, ...settings } = JSON.parse(await readFile(file, "utf8"));
		await writeFile(file, JSON.stringify(settings));
		const { session, controller } = await start();
		const beforeRequest = session.sessionManager.getLeafId();
		if (!beforeRequest) throw new Error("缺少会话起始节点");
		await session.prompt("使用默认工具");
		expect(requestedTools()).toContain("powershell");
		expect(requestedTools()).not.toContain("bash");
		controller.set("powershell", false);
		controller.set("bash", true);
		await session.recovery.navigateTree(beforeRequest, { summarize: false });
		await session.prompt("使用手动选择的工具");
		expect(requestedTools()).toContain("bash");
		expect(requestedTools()).not.toContain("powershell");
	});

	it("恢复会话时 MCP 参数变为仅脚本可用，不会沿用旧的直接声明", async () => {
		const fixturePath = await writeMcpFixture(cwd);
		await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { fixture: {
			command: process.execPath, args: [fixturePath], exposure: "direct",
		} } }));

		const name = "mcp__fixture__probe";
		let host = await start();
		await host.session.prompt("使用直接工具");
		expect(requestedTools()).toContain(name);
		const file = host.session.sessionManager.getSessionFile();
		await writeMcpFixture(cwd, { scriptOnly: true });
		host = await start(file);
		await expect.poll(() => host.controller.snapshot().tools.find(tool => tool.name === name)).toMatchObject({ exposure: "codemode" });
		await host.session.prompt("使用恢复的工具选择");
		expect(requestedTools()).not.toContain(name);
	});

	it("配置排除搜索后，重载保留排除项和会话选择", async () => {
		await excludeSearch();
		const { session, controller, reload } = await start();
		controller.set("write", true);
		await session.prompt("使用显式排除");
		expect(requestedTools()).toEqual(["read", "write"]);
		await reload(new AbortController().signal);
		await session.prompt("重载后继续");
		expect(requestedTools()).toEqual(["read", "write"]);
	});

	it("首次请求前重载保留选择，不启用未选工具", async () => {
		const { session, controller, reload } = await start();
		controller.set("bash", false);
		await reload(new AbortController().signal);
		await session.prompt("沿用当前选择");
		expect(requestedTools()).toEqual(["read", "write"]);
	});

	it("恢复空工具分支时不启用未选工具，但允许手动选择", async () => {
		await excludeSearch();
		let host = await start();
		for (const name of selected(host.controller)) host.controller.set(name, false);
		await host.session.prompt("不用工具");
		expect(requestedTools()).toEqual([]);
		const file = host.session.sessionManager.getSessionFile();
		host = await start(file);
		await host.session.prompt("继续不用工具");
		expect(requestedTools()).toEqual([]);
		host.controller.set("grep", true);
		await host.session.prompt("使用新工具");
		expect(requestedTools()).toEqual(["grep"]);
	});

	it("保存 codemode 为默认值后，新会话使用脚本入口，恢复旧会话仍使用分支选择", async () => {
		let host = await start();
		host.controller.set("bash", false);
		host.controller.set("codemode", true);
		await host.controller.persist();
		host.controller.set("codemode", false);
		await host.session.prompt("保存分支选择");
		expect(requestedTools()).toEqual(["read", "write"]);
		const systems = host.session.messages.filter(message => message.role === "system");
		const file = host.session.sessionManager.getSessionFile();
		host = await start();
		await host.session.prompt("使用全局默认值");
		expect(requestedTools()).toEqual(["codemode"]);
		host = await start(file);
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
		const file = host.session.sessionManager.getSessionFile();
		if (!leaf) throw new Error("缺少分支");
		host.controller.set("codemode", false);
		host = await start(file);
		await host.session.prompt("恢复脚本分支");
		expect(requestedTools()).toEqual(["codemode"]);
		host.controller.set("codemode", false);
		await host.session.prompt("直接调用分支");
		expect(requestedTools()).toEqual(["read", "bash", "write"]);
		await host.session.recovery.navigateTree(leaf, { summarize: false });
		await host.session.prompt("回到脚本分支");
		expect(requestedTools()).toEqual(["codemode"]);
	});
});
