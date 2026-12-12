import { createCanvas } from "@napi-rs/canvas";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeMcpFixture } from "../gui/helpers/mcp-fixture.ts";
import { SessionManager } from "../../src/harness/session/manager.ts";
import { useTempDir } from "../helpers/lifecycle.ts";
import { startModelServer, type ModelRequest, type ModelResponse } from "./model-server.ts";
import { countTextTokensSync } from "../../src/harness/token-counter/count.ts";

const exec = promisify(execFile);
const builtCli = path.resolve(process.platform === "win32" ? "dist/tui/opi.exe" : "dist/tui/opi");
const temp = useTempDir("opi-cli-");
let cli: string;
let cwd: string;
let agentDir: string;
let env: Record<string, string>;
let server: Awaited<ReturnType<typeof startModelServer>>;
let respond: (request: ModelRequest) => ModelResponse | Promise<ModelResponse>;

beforeEach(async () => {
	cwd = path.join(temp.path, "workspace");
	agentDir = path.join(temp.path, ".pi", "agent");
	cli = path.join(temp.path, path.basename(builtCli));
	await copyFile(builtCli, cli, constants.COPYFILE_FICLONE);
	respond = (request) => ({ text: JSON.stringify(request) });
	server = await startModelServer((request) => respond(request));
	env = {
		PATH: process.env.PATH ?? "", HOME: temp.path, USERPROFILE: temp.path,
		PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1",
		OPI_NO_NOTIFICATIONS: "1", NODE_NO_WARNINGS: "1", TERM: "xterm-256color",
		...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }),
		...(process.env.ProgramFiles === undefined ? {} : { ProgramFiles: process.env.ProgramFiles }),
	};
	await mkdir(cwd, { recursive: true });
	await mkdir(path.join(agentDir, "configs"), { recursive: true });
	await mkdir(path.join(agentDir, "agents"), { recursive: true });
	await writeFile(path.join(cwd, "sample.ts"), "export const value = 1;\n");
	await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({
		defaultProvider: "opi-fixture", defaultModel: "test", defaultThinkingLevel: "off",
		quietStartup: true, tuiMode: "fullscreen",
		compaction: { enabled: false }, retry: { enabled: false },
	}));
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "opi-fixture": {
		baseUrl: server.url, api: "openai-completions", apiKey: "fixture-key",
		models: [{ id: "test", name: "Fixture", reasoning: true, input: ["text", "image"], contextWindow: 128000, maxTokens: 4096,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	} } }), { mode: 0o600 });
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await writeFile(path.join(agentDir, "agents", "scout.md"), "---\nname: scout\ndescription: Read a source file\ntools: read\n---\nInspect the assigned file.\n");
});

afterEach(async () => { await server?.close(); });

async function run(args: string[], input = "") {
	const pending = exec(cli, args, { cwd, env, timeout: 25_000, maxBuffer: 8 * 1024 * 1024 });
	pending.child.stdin?.end(input);
	return pending;
}

async function printToolRequest(args: string[]) {
	const result = await run(["-p", "--offline", "--approve", "--no-session", ...args, "Run the fixture"]);
	expect(result.stderr).toBe("");
}

function readResults(file: string) {
	return SessionManager.open(file).getBranch().flatMap(entry =>
		entry.type === "message" && entry.message.role === "toolResult" ? [entry.message] : []);
}

async function runTools(args: string[] = []) {
	const file = path.join(temp.path, crypto.randomUUID() + ".jsonl");
	const result = await run(["-p", "--offline", "--approve", "--session", file, ...args, "Run the fixture"]);
	expect(result.stderr).toBe("");
	return readResults(file);
}

function sequence(responses: ModelResponse[]): void {
	respond = (request) => responses[request.messages.filter((message) => message.role === "tool").length]
		?? { text: "completed" };
}

function expectFullscreenImageOrder(output: string): void {
	const start = output.indexOf("\x1b[?1049h");
	const end = output.indexOf("\x1b[?1049l", start);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	// Pi 退出时切回普通模式并回放记录。这里只检查实际全屏区间。
	const frames = [...output.slice(start, end).matchAll(/\x1b\[\?2026h([\s\S]*?)\x1b\[\?2026l/g)]
		.map((match) => match[1] ?? "")
		.filter((frame) => /\x1b_Ga=(?:T|p),/.test(frame));
	expect(frames.length).toBeGreaterThan(0);
	for (const frame of frames) {
		const imageStart = frame.search(/\x1b_Ga=(?:T|p),/);
		expect(/\x1b\[(?:[012]?K|[23]J)/.test(frame.slice(imageStart))).toBe(false);
	}
}

describe("standalone opi CLI", () => {
	it("输出版本并校验会话 ID", async () => {
		expect((await run(["--version"])).stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
		await expect(run(["--session-id", "../invalid", "-p", "test"])).rejects.toMatchObject({ code: 1 });
	});

	it("--help 列出宿主支持的远程工作区和 Pi 的会话选项", async () => {
		const { stdout } = await run(["--help"]);
		expect(stdout).toContain("--ssh alias[:path]");
		expect(stdout.includes("--wsl distro[:path]")).toBe(process.platform === "win32");
		expect(stdout).toContain("--session-dir");
	});

	it("拒绝同时指定 SSH 和 WSL", async () => {
		await expect(run(["--ssh", "host", "--wsl", "Ubuntu", "-p", "test"])).rejects.toMatchObject({ stderr: expect.stringContaining("--ssh or --wsl") });
	});

	it.runIf(process.platform === "win32" && process.env.OPI_TEST_WSL_DISTRO)("--wsl 和 --continue 使用同一发行版的已保存会话", async () => {
		const args = ["--wsl", `${process.env.OPI_TEST_WSL_DISTRO}:/tmp`, "--offline", "--no-approve", "--no-mcp", "-p"];
		respond = () => ({ text: "first WSL reply" });
		await run([...args, "first WSL question"]);
		respond = request => ({ text: JSON.stringify(request.messages) });
		expect((await run(["--continue", ...args, "second WSL question"])).stdout).toContain("first WSL reply");
	}, 60_000);

	it("--export 将保存的会话导出为 HTML", async () => {
		const session = path.join(temp.path, "export.jsonl");
		const html = path.join(cwd, "export.html");
		await run(["--offline", "--approve", "--session", session, "-p", "export fixture"]);
		const result = await run(["--export", session, html]);
		expect(result.stdout).toContain(`Exported to: ${html}`);
		expect(await readFile(html, "utf8")).toMatch(/<!doctype html>/i);
	});

	it("--agent-dir 优先于环境变量，-- 后的参数留在消息中", async () => {
		env.PI_CODING_AGENT_DIR = path.join(temp.path, "unused");
		await run(["--agent-dir", agentDir, "--offline", "--approve", "--no-session", "-p", "--", "--agent-dir", "list"]);
		expect(server.requests.at(-1)?.messages.filter(({ role }) => role === "user").map(({ content }) => content)).toEqual([
			[{ type: "text", text: "--agent-dir" }], [{ type: "text", text: "list" }],
		]);
	});

	it("显式空 defaultTools 不被静态工具注册扩大", async () => {
		const file = path.join(agentDir, "settings.json");
		const settings = JSON.parse(await readFile(file, "utf8"));
		await writeFile(file, JSON.stringify({ ...settings, defaultTools: [] }));
		await printToolRequest([]);
		expect(server.requests[0]?.tools ?? []).toEqual([]);
	});

	it.each([
		{ flags: ["--no-tools"], expected: [] },
		{ flags: ["--no-tools", "--tools", "+read"], expected: ["read"] },
		{ flags: ["--tools", "read"], expected: ["read"] },
		{ flags: ["--tools", "read,mcp__fixture__*", "--exclude-tools", "*__refresh"], expected: ["mcp__fixture__probe", "read"] },
		{ flags: ["--no-builtin-tools"], expected: ["mcp__fixture__probe", "mcp__fixture__refresh"] },
	])("直接发布的 MCP 工具遵循 $flags", async ({ flags, expected }) => {
		const fixture = await writeMcpFixture(cwd);
		const config = { command: process.execPath, args: [fixture], exposure: "direct" };
		await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { fixture: config } }));
		await printToolRequest(flags);
		expect(server.requests[0]?.tools?.map(t => t.function.name).sort() ?? []).toEqual(expected);
	});

	it.each(["direct", "deferred"])("CLI 续写 GUI 分支时保留 %s 服务与单工具开关，再应用命令行增减项", async exposure => {
		const fixture = await writeMcpFixture(cwd);
		const config = { command: process.execPath, args: [fixture], exposure };
		await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { left: config, ...(exposure === "direct" && { right: config }) } }));
		const manager = SessionManager.create(cwd, path.join(agentDir, "sessions"));
		manager.appendMessage({ role: "system", content: "fixture", timestamp: 1 });
		manager.appendMessage({ role: "user", content: "建立分支", timestamp: 2 });
		manager.appendCustomEntry("gui-mcp-servers", { left: false });
		manager.appendCustomEntry("gui-mcp-tools", { mcp__right__probe: false });
		const file = manager.getSessionFile();
		if (!file) throw new Error("缺少分支文件");
		const result = await run(["-p", "--offline", "--approve", "--session", file, "--tools", "+read,-bash", "继续"]);
		expect(result.stderr).toBe("");
		expect(server.requests[0]?.tools?.map(t => t.function.name).sort()).toEqual(exposure === "direct" ? ["mcp__right__refresh", "read"] : ["read"]);
	});

	const nonShellTools = ["edit", "find", "grep", "ls", "read", "skill", "webfetch", "websearch", "write"];
	const shell = process.platform === "win32" ? "powershell" : "bash";
	const defaultTools = [shell, ...nonShellTools];
	it.each([
		{ defaults: undefined, flags: [], expected: defaultTools },
		{ defaults: undefined, flags: ["--tools", "-bash"], expected: defaultTools.filter((name) => name !== "bash") },
		{ defaults: undefined, flags: ["--tools", "-powershell"], expected: defaultTools.filter((name) => name !== "powershell") },
		{ defaults: undefined, flags: ["--tools", "read"], expected: ["read"] },
		{ defaults: ["-bash"], flags: [], expected: defaultTools.filter((name) => name !== "bash") },
		{ defaults: ["read", "bash", "-bash", "+find"], flags: [], expected: ["find", "read"] },
		{ defaults: ["+codemode"], flags: ["--tools", "-codemode"], expected: defaultTools },
		{ defaults: undefined, flags: ["--no-tools"], expected: [] },
	])("opi 默认集合和原生 CLI 增减：$defaults / $flags", async ({ defaults, flags, expected }) => {
		const file = path.join(agentDir, "settings.json");
		const { defaultTools: _previous, ...settings } = JSON.parse(await readFile(file, "utf8"));
		const configured = { ...settings, ...(defaults === undefined ? {} : { defaultTools: defaults }) };
		await writeFile(file, JSON.stringify(configured));
		await printToolRequest(flags);
		expect(server.requests[0]?.tools?.map((tool) => tool.function.name).sort() ?? []).toEqual(expected.toSorted());
		expect(JSON.parse(await readFile(file, "utf8")).defaultTools).toEqual(defaults);
	});

	it.each([
		{ selection: "+read,-bash", expected: ["find", "read"] },
		{ selection: "read", expected: ["read"] },
	])("--tools $selection 增减或替换默认集合", async ({ selection, expected }) => {
		const settings = JSON.parse(await readFile(path.join(agentDir, "settings.json"), "utf8"));
		await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ ...settings, defaultTools: ["find", "bash"] }));
		await printToolRequest(["--tools", selection]);
		expect(server.requests[0]?.tools?.map((tool) => tool.function.name).sort()).toEqual(expected);
	});

	it.each([
		{ projectTools: ["-bash", "+find"], expected: ["find", "read"] },
		{ projectTools: ["write"], expected: ["write"] },
		{ projectTools: [], expected: ["bash", "read"] },
	])("项目 defaultTools 沿用 SDK 合并语义：$projectTools", async ({ projectTools, expected }) => {
		const settings = JSON.parse(await readFile(path.join(agentDir, "settings.json"), "utf8"));
		await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ ...settings, defaultTools: ["read", "bash"] }));
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		const project = JSON.stringify({ defaultTools: projectTools }, null, 2);
		await writeFile(path.join(cwd, ".pi", "settings.json"), project);
		await printToolRequest([]);
		expect(server.requests[0]?.tools?.map((tool) => tool.function.name).sort() ?? []).toEqual(expected);
		expect(await readFile(path.join(cwd, ".pi", "settings.json"), "utf8")).toBe(project);
	});

	it.each([undefined, "on", "only"])("codemode 启用后只声明脚本入口和 model-only 工具，忽略 mode=%s", async (mode) => {
		const settingsPath = path.join(agentDir, "settings.json");
		const settings = JSON.parse(await readFile(settingsPath, "utf8"));
		await writeFile(settingsPath, JSON.stringify({ ...settings, ...(mode ? { codemode: { mode } } : {}) }));
		await runTools(["--tools", "read,bash,skill,subagent,codemode"]);
		expect(server.requests[0]?.tools?.map((tool) => tool.function.name).sort()).toEqual(["codemode", "skill", "subagent"]);
	});

	it("codemode 使用 api 查询签名并按返回类型读取文件", async () => {
		sequence([
			{ tool: "codemode", args: { code: 'return await api({query:"Read one text image PDF file", limit:1});' } },
			{ tool: "codemode", args: { code: 'text(await tools.read({path:"sample.ts"}));' } },
		]);
		const results = await runTools(["--tools", "read,codemode"]);
		expect(results.every((result) => result.isError === false)).toBe(true);
		expect(JSON.stringify(results[0]?.content)).toContain("read(args:");
		expect(JSON.stringify(results[1]?.content)).toContain("export const value = 1");
	});

	it("codemode 原生模型目录可调用，并开放图片生成和分类 API", async () => {
		sequence([{ tool: "codemode", args: { code: `
			const available = await models.getAvailableOfType("chat", "opi-fixture");
			const selected = await models.getModelOfType("chat", "opi-fixture", "test");
			text({models: available.map(model => model.id), selected: selected.id,
				images: "generateImages" in models, classifiers: "classify" in models});
		` } }]);
		const results = await runTools(["--tools", "codemode"]);
		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({ isError: false });
		expect(results[0]?.content).toEqual(expect.arrayContaining([
			expect.objectContaining({ type: "text", text: '{"models":["test"],"selected":"test","images":true,"classifiers":true}' }),
		]));
	});

	it("codemode 跨调用存储只提交成功脚本的写入", async () => {
		sequence([
			{ tool: "codemode", args: { code: 'const r = await tools.find({query:"sample"}); store("files", r.matches);' } },
			{ tool: "codemode", args: { code: 'store("files", []); text("partial"); throw new Error("discard writes");' } },
			{ tool: "codemode", args: { code: 'text(await tools.read({path:load("files")[0].path})); store("files", undefined);' } },
			{ tool: "codemode", args: { code: 'return load("files") === undefined;' } },
		]);
		const results = await runTools(["--tools", "find,read,codemode"]);
		expect(results).toHaveLength(4);
		expect(results[0]?.isError).toBe(false);
		expect(results[1]?.isError).toBe(true);
		expect(JSON.stringify(results[1]?.content)).toContain("partial");
		expect(results[2]?.isError, JSON.stringify(results)).toBe(false);
		expect(JSON.stringify(results[2]?.content)).toContain("export const value = 1");
		expect(JSON.stringify(results[3]?.content)).toContain("true");
	});

	it("codemode 在独立二进制中执行，嵌套 Bash 后可继续编辑且保留调用记录", async () => {
		sequence([
			{ tool: "codemode", args: { code: 'text(await tools.read({path: "sample.ts"}));' } },
			{ tool: "codemode", args: { code: `await Promise.all([
				tools.bash({command: "printf 'one\\\\n' > sample.ts"}),
				tools.bash({command: "sleep 0.2; printf 'two\\\\n' > sample.ts"})
			]); text("nested done");` } },
			{ tool: "codemode", args: { code: 'text(await tools.edit({path: "sample.ts", edits: [{old: "two", new: "three"}]}));' } },
		]);
		const events = await runTools(["--tools", "read,bash,edit,codemode"]);
		const results = events;
		expect(results).toHaveLength(3);
		expect(results.every((result) => result.isError === false)).toBe(true);
		expect(results[1]).toMatchObject({ nestedCalls: { complete: true, calls: [{ name: "bash", status: "ok" }, { name: "bash", status: "ok" }] } });
		expect(events.flatMap(r => r.nestedCalls?.calls ?? [])).toHaveLength(4);
		expect(await readFile(path.join(cwd, "sample.ts"), "utf8")).toBe("three\n");
	});

	it("codemode 超时取消嵌套命令，释放唯一的 worker 名额和文件观察窗口后可继续编辑", async () => {
		env.PI_CODEMODE_MAX_WORKERS = "1";
		sequence([
			{ tool: "codemode", args: { code: 'text(await tools.read({path: "sample.ts"}));' } },
			{ tool: "codemode", args: { code: '// @options: {"timeout_ms": 1000}\nawait tools.bash({command: "printf changed > sample.ts; sleep 10"});' } },
			{ tool: "codemode", args: { code: 'text(await tools.edit({path: "sample.ts", edits: [{old: "changed", new: "after-abort"}]}));' } },
		]);
		const results = await runTools(["--tools", "read,bash,edit,codemode"]);
		expect(results[1]?.isError).toBe(true);
		expect(results[2]?.isError, JSON.stringify(results)).toBe(false);
		expect(await readFile(path.join(cwd, "sample.ts"), "utf8")).toBe("after-abort");
	});

	it("codemode 嵌套调用仍执行审批，存在性检查排除 model-only 工具", async () => {
		sequence([{ tool: "codemode", args: { code: `
			const blocked = await Promise.allSettled([tools.bash({command: "sudo true"})]);
			text({status: blocked[0].status, bash: "bash" in tools, skill: "skill" in tools, subagent: "subagent" in tools});
		` } }]);
		const events = await runTools(["--tools", "bash,skill,subagent,codemode"]);
		const results = events;
		expect(results[0]).toMatchObject({ isError: false });
		expect(results[0]?.content).toEqual(expect.arrayContaining([
			expect.objectContaining({ type: "text", text: '{"status":"rejected","bash":true,"skill":false,"subagent":false}' }),
		]));
		expect(events.flatMap(r => r.nestedCalls?.calls ?? [])).toContainEqual(expect.objectContaining({ name: "bash", status: "error" }));
	});

	it.each(["skill", "subagent"])("codemode 拒绝脚本调用 model-only 工具 %s", async (name) => {
		sequence([{ tool: "codemode", args: { code: `await tools.${name}({});` } }]);
		const events = await runTools(["--tools", "skill,subagent,codemode"]);
		expect(events[0]).toMatchObject({ isError: true });
		expect(JSON.stringify(events)).toContain(`tools.${name} does not exist`);
		expect(events.some(r => r.nestedCalls?.calls.some(c => c.name === name))).toBe(false);
	});

	it("codemode 拒绝模型绕过脚本直接调用普通工具", async () => {
		sequence([{ tool: "read", args: { path: "sample.ts" } }]);
		const events = await runTools(["--tools", "read,codemode"]);
		const results = events;
		expect(results[0]).toMatchObject({ isError: true });
		expect(JSON.stringify(results)).toContain("Call this tool from a codemode script");
		expect(JSON.stringify(results)).not.toContain("export const value");
	});

	it("codemode 用结构化搜索完成依赖读取，减少模型往返和中间输出", async () => {
		for (let i = 0; i < 50; i++) await writeFile(path.join(cwd, `sample-unused-${i}.ts`), "unused\n");
		sequence([{ tool: "find", args: { query: "sample", glob: "*.ts" } }, { tool: "read", args: { path: "sample.ts" } }]);
		await runTools(["--tools", "find,read"]);
		const direct = [...server.requests];
		sequence([{ tool: "codemode", args: { code: `
			const found = await tools.find({query: "sample", glob: "*.ts"});
			const target = found.matches.find(m => m.path === "sample.ts");
			text(await tools.read({path: target.path}));
		` } }]);
		const events = await runTools(["--tools", "find,read,codemode"]);
		const scripted = server.requests.slice(direct.length);
		expect(events[0]?.isError).toBe(false);
		expect(JSON.stringify(scripted.at(-1)?.messages)).toContain("export const value = 1");
		const measure = (requests: ModelRequest[]) => ({
			requests: requests.length,
			toolOutputTokens: countTextTokensSync(JSON.stringify(requests.at(-1)?.messages.filter((message) => message.role === "tool"))).tokens,
			requestTokens: requests.reduce((sum, request) => sum + countTextTokensSync(JSON.stringify(request)).tokens, 0),
		});
		const baseline = measure(direct), codemode = measure(scripted);
		expect(codemode.requests).toBe(2);
		expect(baseline.requests).toBe(3);
		expect(codemode.toolOutputTokens).toBeLessThan(baseline.toolOutputTokens);
		console.info("codemode fixture (estimated tokens)", { baseline, codemode });
	});

	it("codemode 的 grep 和 Bash 返回结构化数据，非零退出码仍可读取", async () => {
		sequence([{ tool: "codemode", args: { code: `
			const found = await tools.grep({query: "value", path: ["sample.ts"]});
			text(found.regions.map(r => ({path:r.path, line:r.start_line})));
			const failed = await tools.bash({command: "printf payload; exit 3"});
			text({output:failed.output, exit_code:failed.exit_code});
		` } }]);
		const events = await runTools(["--tools", "grep,bash,codemode"]);
		const results = events;
		expect(results[0]?.isError).toBe(false);
		expect(JSON.stringify(results)).toContain("payload");
		expect(JSON.stringify(results)).toContain("sample.ts");
		expect(results[0]).toMatchObject({ nestedCalls: { calls: [{ name: "grep", status: "ok" }, { name: "bash", status: "error" }] } });
	});

	it("工具回路覆盖读写、WASM 解析 worker 和 Bash", async () => {
		await writeFile(path.join(cwd, "large.ts"), "export const valueInWorker = 3;\n" + "// worker input\n".repeat(20_000));
		sequence([
			{ tool: "ls", args: { path: "." } }, { tool: "find", args: { query: "sample" } },
			{ tool: "read", args: { path: "sample.ts" } }, { tool: "grep", args: { query: "value", path: ["sample.ts", "large.ts"] } },
			{ tool: "edit", args: { path: "sample.ts", edits: [{ old: "value = 1", new: "value = 2" }] } },
			{ tool: "write", args: { path: "created.txt", content: "written by opi\n" } },
			{ tool: "bash", args: { command: "printf opi-bash" } },
		]);
		const results = await runTools(["--tools", "+bash"]);
		expect(results.map((result) => result["toolName"])).toEqual(["ls", "find", "read", "grep", "edit", "write", "bash"]);
		expect(results.every((result) => !result["isError"]), JSON.stringify(results)).toBe(true);
		expect(JSON.stringify(results.at(-1))).toContain("opi-bash");
		expect(await readFile(path.join(cwd, "sample.ts"), "utf8")).toContain("value = 2");
		expect(await readFile(path.join(cwd, "created.txt"), "utf8")).toBe("written by opi\n");
	});

	it("PDF 文字和页面渲染使用内嵌资源及原生 Canvas", async () => {
		await copyFile(path.resolve("tests/harness/file-tools/fixtures/read/two-page.pdf"), path.join(cwd, "sample.pdf"));
		sequence([{ tool: "read", args: { path: "sample.pdf", pages: "1" } }]);
		const results = await runTools();
		expect(results).toHaveLength(1);
		expect(results[0]?.["isError"], JSON.stringify(results)).toBe(false);
		expect(JSON.stringify(results)).toContain('"image"');
	});

	const archive = process.env.OPI_TEST_TUI_ARCHIVE;
	it.each(["binary", "source", ...(archive ? ["node", "bun"] : [])])("子代理使用独立上下文和配置的工具：%s", async (runtime) => {
		respond = (request) => {
			const parent = !request.messages.some((message) => message.role === "user" && JSON.stringify(message.content).includes("Read sample.ts"));
			if (request.messages.some((message) => message.role === "tool")) return { text: JSON.stringify(request.messages) };
			return parent ? { tool: "subagent", args: { profile: "scout", task: "Read sample.ts" } }
				: { tool: "read", args: { path: "sample.ts" } };
		};
		let events: ReturnType<typeof readResults>;
		const file = path.join(temp.path, "parent.jsonl");
		if (runtime !== "binary") {
			let entry = path.resolve("src/tui/main.ts");
			if (runtime !== "source" && archive) {
				await exec("tar", ["--zstd", "-xf", path.resolve(archive), "-C", temp.path]);
				entry = path.join(temp.path, "app", "main.mjs");
			}
			const child = exec(runtime === "source" ? "bun" : runtime, [entry, "-p", "--offline", "--approve", "--session", file, "--tools", "read,subagent", "Run the fixture"], { cwd, env, timeout: 25_000, maxBuffer: 8 * 1024 * 1024 });
			child.child.stdin?.end();
			const { stderr } = await child;
			expect(stderr).toBe("");
			events = readResults(file);
		} else {
			events = await runTools(["--tools", "read,subagent"]);
		}
		const results = events;
		expect(results).toHaveLength(1);
		expect(results[0], JSON.stringify(results)).toMatchObject({ toolName: "subagent", isError: false });
		expect(JSON.stringify(results)).toContain("value = 1");
		const child = server.requests.find(request => request.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("Read sample.ts")));
		expect(child?.tools?.map(tool => tool.function.name)).toEqual(["read"]);
		expect(JSON.stringify(child?.messages)).not.toContain("Run the fixture");
	});

	it.each([["subagent,find,read", ["find", "read"]], ["subagent", []]] as const)("通用委派继承启用工具 %s，独立加载规则并继承当前模型与思考等级", async (tools, expected) => {
		await rm(path.join(agentDir, "agents"), { recursive: true });
		await mkdir(path.join(cwd, ".pi"));
		await writeFile(path.join(agentDir, "AGENTS.md"), "Personal instruction fixture");
		await writeFile(path.join(cwd, "AGENTS.md"), "Project instruction fixture");
		await writeFile(path.join(cwd, ".pi", "SYSTEM.md"), "Workspace system fixture");
		const file = path.join(agentDir, "models.json");
		const catalog = JSON.parse(await readFile(file, "utf8"));
		const models = catalog.providers["opi-fixture"].models;
		models.push({ ...models[0], id: "parent", name: "Parent" });
		await writeFile(file, JSON.stringify(catalog));
		respond = request => request.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("Parent-only request")) && !request.messages.some(message => message.role === "tool")
			? { tool: "subagent", args: { task: "Inspect the workspace" } } : { text: "done" };
		const parent = path.join(temp.path, "parent.jsonl");
		const result = exec("bun", [path.resolve("src/tui/main.ts"), "-p", "--offline", "--approve", "--session", parent,
			"--model", "opi-fixture/parent", "--thinking", "high", "--tools", tools, "Parent-only request"], { cwd, env, timeout: 25_000 });
		result.child.stdin?.end();
		await result;
		expect(readResults(parent)).toMatchObject([{ toolName: "subagent", isError: false }]);
		const child = server.requests.find(request => request.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("Inspect the workspace")));
		expect(child?.model).toBe("parent");
		const messages = JSON.stringify(child?.messages);
		for (const text of ["Personal instruction fixture", "Project instruction fixture", "Workspace system fixture", "Inspect the workspace"]) expect(messages).toContain(text);
		expect(messages).not.toContain("Parent-only request");
		expect(child?.tools?.map(tool => tool.function.name).sort() ?? []).toEqual(expected);
		expect(child).toHaveProperty("reasoning_effort", "high");
	});

	it("管道、附件与第一条消息按序合并，后续消息单独请求", async () => {
		respond = request => ({ text: request.messages.filter(message => message.role === "user").length === 1 ? "first reply" : "final reply" });
		const result = await run(["--agent-dir", path.relative(cwd, agentDir), "-p", "--offline", "--approve", "--no-session",
			"@sample.ts", "FIRST_INPUT", "--", "--agent-dir"], "PIPE_INPUT");
		expect(result.stdout.trim()).toBe("final reply");
		expect(server.requests).toHaveLength(2);
		expect(JSON.stringify(server.requests[0]?.messages.at(-1))).toMatch(/PIPE_INPUT.*value = 1.*FIRST_INPUT/);
		expect(JSON.stringify(server.requests[1]?.messages.at(-1))).toContain("--agent-dir");
	});

	it.each(["length", "content_filter"] as const)("模型因 %s 停止时返回失败并保存会话", async finish => {
		respond = () => ({ text: "partial", finish });
		const file = path.join(cwd, "incomplete.jsonl");
		await expect(run(["-p", "--offline", "--session", file, "question"])).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/length|filter|error/i) });
		expect(SessionManager.open(file).getBranch().at(-1)).toMatchObject({ type: "message", message: { role: "assistant", stopReason: finish === "length" ? "length" : "error" } });
	});

	it("--session-id 通过文件头找回改名后的会话", async () => {
		const dir = path.join(temp.path, "history");
		const manager = SessionManager.create(cwd, dir);
		manager.appendMessage({ role: "user", content: "OLD_INPUT", timestamp: 1 });
		const file = manager.getSessionFile();
		if (!file) throw new Error("会话未保存");
		const renamed = path.join(dir, "renamed.jsonl");
		await rename(file, renamed);
		respond = () => ({ text: "CONTINUED" });
		await run(["-p", "--offline", "--session-dir", dir, "--session-id", manager.getSessionId(), "next"]);
		expect(JSON.stringify(server.requests[0])).toContain("OLD_INPUT");
		expect(await readFile(renamed, "utf8")).toContain("CONTINUED");
	});

	it("保留 stdin、@file、提示词参数和模板", async () => {
		const prompt = path.join(temp.path, "review.md");
		await writeFile(prompt, "Review $1\n");
		const result = await run(["--offline", "--approve", "--no-session", "-p", "--prompt-template", prompt,
			"--system-prompt", "Custom role marker.", "--append-system-prompt", "Appended marker.", "@sample.ts", "cli marker"], "stdin marker\n");
		for (const marker of ["Custom role marker.", "Appended marker.", "value = 1", "cli marker", "stdin marker"]) expect(result.stdout).toContain(marker);
		const template = await run(["--offline", "--approve", "--no-session", "-p", "--prompt-template", prompt, "/review file"]);
		expect(template.stdout).toContain("Review file");
	});

	it("拒绝已移除的参数，正常启动也不执行用户插件", async () => {
		const directory = path.join(agentDir, "extensions");
		await mkdir(directory);
		const marker = path.join(temp.path, "unexpected");
		const plugin = path.join(directory, "external.js");
		await writeFile(plugin, `import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "loaded");`);
		for (const flags of [["--mode", "json"], ["--mode", "rpc"], ["-e", plugin], ["--extension", plugin], ["--no-extensions"]]) {
			await expect(run([...flags, "-p", "test"])).rejects.toMatchObject({ code: 1 });
		}
		await printToolRequest([]);
		await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
		expect(server.requests).toHaveLength(1);
	});

	it("codemode 按提示路径只读访问内嵌文档，不解包到用户缓存", async () => {
		await writeFile(path.join(agentDir, "configs/file-tools.jsonc"), '{"blocked_path":["configuration.md"]}');
		respond = ({ tools, messages }) => {
			if (messages.some(message => message.role === "tool")) return { text: "done" };
			const description = tools?.find(tool => tool.function.name === "codemode")?.function.description;
			const doc = description?.match(/When a script does not work as described: (.+\.md)\./)?.[1];
			if (!doc) throw new Error("codemode 未提供文档路径");
			return { tool: "codemode", args: { code: `
				const path = ${JSON.stringify(doc)};
				text(await tools.read({path, lines: "1-2"}));
				const hits = await tools.grep({path: [${JSON.stringify(path.dirname(doc))}], glob: "*.md", mode: "regex", query: "^# "});
				text("Matched documents: " + new Set(hits.regions.map(region => region.path)).size);
				await Promise.allSettled([tools.write({path, content: "replacement"}),
					tools.read({path: ${JSON.stringify(path.join(path.dirname(doc), "../models/configuration.md"))}})]);
			` } };
		};
		const events = await runTools(["--tools", "read,grep,write,codemode"]);
		const [result] = events;
		expect(result).toMatchObject({ isError: false });
		const output = JSON.stringify(result?.content);
		expect(output).toContain("# Codemode");
		expect(output).toContain("Matched documents: 2");
		const failures = events.flatMap(r => r.nestedCalls?.calls ?? []).filter(c => c.status === "error");
		for (const [tool, code] of [["write", "File could not be written"], ["read", "Path is blocked"]]) {
			expect(failures.find(event => event.name === tool)?.error).toContain(code);
		}
		await expect(access(path.join(temp.path, ".pi/cache/opi"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.skipIf(process.platform !== "linux")("独立二进制在图片终端渲染公式，无动态字体加载错误", async () => {
		respond = () => ({ text: "$$\n" + String.raw`\mathbb{R} \ni x = \frac{\alpha^2}{\sqrt{y}}` + "\n$$" });
		const pending = exec("/usr/bin/script", ["-qfec", `stty cols 120 rows 40; exec '${cli}' --offline --approve --no-session 'Render math'`, "/dev/null"], {
			cwd, env: { ...env, TERM_PROGRAM: "kitty" }, timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
		});
		let output = "";
		let requestedExit = false;
		pending.child.stdout?.on("data", (chunk) => {
			output += String(chunk);
			if (!requestedExit && (output.includes("iVBORw0KGgo") || output.includes("Cannot find module") || output.includes("initialization failed"))) {
				requestedExit = true;
				setTimeout(() => pending.child.stdin?.write("\u0004"), 200);
			}
		});
		const result = await pending;
		expect(result.stderr).toBe("");
		expect(result.stdout).toContain("\u001b_G");
		expect(result.stdout).toContain("iVBORw0KGgo");
	}, 25_000);

	it.skipIf(process.platform !== "linux")("终端宿主读取多行图片，完整帧先清行再绘图", async () => {
		const canvas = createCanvas(180, 180);
		const context = canvas.getContext("2d");
		context.fillStyle = "#ff6060";
		context.fillRect(0, 0, 180, 90);
		context.fillStyle = "#6060ff";
		context.fillRect(0, 90, 180, 90);
		await writeFile(path.join(cwd, "picture.png"), canvas.toBuffer("image/png"));
		sequence([{ tool: "read", args: { path: "picture.png" } }, { text: "Image read completed." }]);
		const pending = exec("/usr/bin/script", ["-qfec", `stty cols 100 rows 35; exec '${cli}' --offline --approve --no-session 'Read image'`, "/dev/null"], {
			cwd, env: { ...env, TERM_PROGRAM: "wezterm" }, timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
		});
		let output = "";
		let requestedExit = false;
		pending.child.stdout?.on("data", (chunk) => {
			output += String(chunk);
			if (!requestedExit && output.includes("iVBORw0KGgo")) {
				requestedExit = true;
				setTimeout(() => pending.child.stdin?.write("\u0004"), 200);
			}
		});
		const result = await pending;
		expect(result.stderr).toBe("");
		expectFullscreenImageOrder(result.stdout);
		const rows = [...result.stdout.matchAll(/\x1b_G[^;\x1b]*,r=(\d+)/g)].map((match) => Number(match[1]));
		expect(rows.some((count) => count > 1)).toBe(true);
		expect(result.stdout).toContain("\x1b[?1006l");
		expect(result.stdout).toContain("\x1b[?1049l");
	}, 25_000);

	it.skipIf(process.platform !== "linux")("终端 /llama 从配置的路由服务加载模型并刷新目录", async () => {
		let loaded = false;
		const router = createServer((request, response) => {
			if (request.url === "/models/load" && request.method === "POST") loaded = true;
			const data = [{ id: "local-gguf", status: { value: loaded ? "loaded" : "unloaded" } }];
			response.setHeader("Content-Type", "application/json");
			response.end(JSON.stringify(request.url === "/models" ? { data } : {}));
		});
		await new Promise<void>(resolve => router.listen(0, "127.0.0.1", resolve));
		const address = router.address();
		if (!address || typeof address === "string") throw new Error("Missing port");
		const pending = exec("/usr/bin/script", ["-qfec", `stty cols 120 rows 40; exec '${cli}' --offline --approve --no-session /llama`, "/dev/null"], {
			cwd, env: { ...env, LLAMA_BASE_URL: `http://127.0.0.1:${address.port}` }, timeout: 10000,
		});
		let output = "";
		pending.child.stdout?.on("data", chunk => { output += String(chunk); });
		try {
			await expect.poll(() => output).toContain("local-gguf");
			pending.child.stdin?.write("\r");
			await expect.poll(() => loaded).toBe(true);
			await expect.poll(() => output).toContain("Loaded local-gguf");
		} finally {
			pending.child.stdin?.write("\x1b");
			await new Promise(resolve => setTimeout(resolve, 100));
			pending.child.stdin?.write("\x04");
			router.close();
			await pending;
		}
	}, 15000);

	it.skipIf(process.platform !== "linux")("启动输入只交付一次，打开模型面板并取回队列后仍能提交多行粘贴草稿", async () => {
		const gate = Promise.withResolvers<ModelResponse>();
		respond = () => server.requests.length === 1 ? gate.promise : { text: "COMPLETED" };
		const pending = exec("/usr/bin/script", ["-qfec", `stty cols 120 rows 40; exec '${cli}' --offline --approve --no-session`, "/dev/null"], {
			cwd, env, timeout: 15000, maxBuffer: 4 * 1024 * 1024,
		});
		const draft = Array.from({ length: 20 }, (_, i) => "草稿-" + i).join("\n");
		let output = "";
		pending.child.stdout?.on("data", chunk => { output += String(chunk); });
		const send = (data: string) => pending.child.stdin?.write(data);
		try {
			await expect.poll(() => output.includes("\x1b[?2004h")).toBe(true);
			send("STARTUP-ONCE\r");
			await expect.poll(() => server.requests.length).toBe(1);
			send("QUEUED-TEXT\r");
			await expect.poll(() => output).toContain("Queued:");
			send("\x1b[200~" + draft + "\x1b[201~");
			await expect.poll(() => output).toContain("[paste #");
			send("\x0c");
			await expect.poll(() => output).toContain("Model");
			send("\x1b");
			await new Promise(resolve => setTimeout(resolve, 100));
			send("\x1b[1;3A");
			await expect.poll(() => output).toContain("草稿-19");
			gate.resolve({ text: "FIRST-SETTLED" });
			await expect.poll(() => output).toContain("FIRST-SETTLED");
			send("\r");
			await expect.poll(() => output).toContain("COMPLETED");
			expect(server.requests).toHaveLength(2);
			const users = server.requests[1]?.messages.filter(m => m.role === "user");
			expect(users).toHaveLength(2);
			expect(JSON.stringify(users?.[0])).toContain("STARTUP-ONCE");
			expect(JSON.stringify(users?.[1])).toContain(JSON.stringify("QUEUED-TEXT\n" + draft).slice(1, -1));
		} finally {
			gate.resolve({ text: "cancelled" });
			send("\x03\x04");
			await pending;
		}
	}, 20000);

	it.skipIf(process.platform !== "linux").each(["regular", "fullscreen"])("独立 TUI 在重载与 /new 后仍能交互：%s", async (mode) => {
		const pending = exec("/usr/bin/script", ["-qfec", `stty cols 120 rows 40; exec '${cli}' --offline --approve --tui-mode ${mode}`, "/dev/null"], {
			cwd, env: { ...env, PI_TIMING: "1" }, timeout: 25_000, maxBuffer: 4 * 1024 * 1024,
		});
		respond = () => ({ text: "REPLY-MARKER" });
		const steps = [
			[mode === "regular" ? "/ commands" : "NEW SESSION", "/reload\r"], ["Reloaded keybindings", "first\r"], ["REPLY-MARKER", "/new\r"],
			[mode === "regular" ? "/ commands" : "NEW SESSION", "second\r"], ["REPLY-MARKER", "\u0004"],
		] as const;
		let output = "";
		let offset = 0;
		let step = 0;
		pending.child.stdout?.on("data", (chunk) => {
			output += String(chunk);
			const current = steps[step];
			if (current === undefined) return;
			const index = output.indexOf(current[0], offset);
			if (index === -1) return;
			offset = index + current[0].length;
			step += 1;
			setTimeout(() => pending.child.stdin?.write(current[1]), 60);
		});
		const result = await pending.catch((error: unknown) => {
			throw new Error(`PTY stopped at step ${step}/${steps.length}: ${JSON.stringify(output.slice(-5000))}`, { cause: error });
		});
		expect(step).toBe(steps.length);
		expect(result.stderr).toBe("");
		if (mode === "fullscreen") expect(result.stdout).toContain("\x1b[?1049l");
	}, 30_000);

});
