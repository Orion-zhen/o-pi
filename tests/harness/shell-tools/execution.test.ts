import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { compile } from "@earendil-works/pi-schema";
import { visibleWidth } from "@earendil-works/pi-tui";

import { buildExecutionEnvironment } from "../../../src/harness/shell-tools/runtime/environment.ts";
import { shellOutputDirectory } from "../../../src/harness/storage/paths.ts";
import { renderShellCall } from "../../../src/tui/chat/shell-tools/renderer.ts";
import { loadShellToolsConfig } from "../../../src/harness/shell-tools/runtime/config.ts";
import { loadedSkill, registeredShellTool, runBash, useShellWorkspace } from "./fixture.ts";
import { preserveEnv } from "../../helpers/lifecycle.ts";
import { deferredVoid } from "../../helpers/async.ts";

let workspace: string;
const temp = useShellWorkspace("o-pi-bash-test-");
const sessionFileOne = path.join("sessions", "1.jsonl");
preserveEnv(
	"PYTHONHOME",
	"VIRTUAL_ENV",
	"PI_SESSION_ID",
	"PI_SESSION_FILE",
	"PI_PROVIDER",
	"PI_MODEL",
	"PI_REASONING_LEVEL",
	"GITHUB_TOKEN",
	"OPENAI_API_KEY",
	"BASH_SAFE_VALUE",
	"PATH",
	"Path",
);

beforeEach(() => {
	workspace = temp.path;
});

describe("bash tool execution", () => {
	it("扩展只注册执行定义，并统一标记失败结果", async () => {
		const tool = registeredShellTool("bash");
		expect(tool).toMatchObject({ name: "bash", executionMode: "sequential" });
		expect(tool.renderCall).toBeUndefined();
		expect(tool.renderResult).toBeUndefined();
		const ctx = { cwd: workspace, sessionManager: { getSessionId: () => "bash-test", getSessionFile: () => undefined, getBranch: () => [] } };
		await expect(tool.execute("failed", { command: "exit 7" }, undefined, undefined, ctx)).resolves.toMatchObject({ isError: true });
		await expect(tool.execute("ok", { command: "printf ok" }, undefined, undefined, ctx)).resolves.toMatchObject({ isError: false });
	});

	it("参数 schema 在执行前拒绝越界 timeout", () => {
		const schema = registeredShellTool("bash").parameters;
		if (typeof schema !== "object" || schema === null) throw new Error("bash tool schema was not registered");
		const validate = compile(schema).check;

		for (const timeout of [0.01, 86_400]) expect(validate({ command: "echo ok", timeout })).toBe(true);
		for (const timeout of [0, -1, 86_400.01]) expect(validate({ command: "echo no", timeout })).toBe(false);
		expect(validate({ command: "echo ok", workdir: "packages/app" })).toBe(true);
		expect(validate({ command: "echo no", workdir: 1 })).toBe(false);
	});

	it("workdir 相对工作区解析，省略时使用工作区", async () => {
		const sub = path.join(workspace, "packages", "app");
		await mkdir(sub, { recursive: true });
		const tool = registeredShellTool("bash");
		const ctx = { cwd: workspace, sessionManager: { getSessionId: () => "workdir", getSessionFile: () => undefined, getBranch: () => [] } };
		const run = (params: { command: string; workdir?: string }) => tool.execute("tool:workdir", params, undefined, undefined, ctx);

		const nested = await run({ command: 'node -p "process.cwd()"', workdir: "packages/app" });
		const fallback = await run({ command: 'node -p "process.cwd()"' });

		expect(nested.content[0]?.text).toContain(`${sub}\n`);
		expect(fallback.content[0]?.text).toContain(`${workspace}\n`);
	});

	it("折叠与展开切换时复用组件，并保留可见命令", () => {
		const theme = {
			fg(_color: string, text: string) { return text; },
			bold(text: string) { return text; },
		};
		const state = {};
		const firstCommand = Array.from({ length: 8 }, (_, index) => `command ${index + 1}`).join("\n");
		const collapsed = renderShellCall(
			{ command: firstCommand },
			theme,
			{ expanded: false, executionStarted: true, lastComponent: undefined, state },
		);
		const collapsedLines = collapsed.render(12);
		const collapsedOutput = collapsedLines.join("\n");
		expect(collapsedLines.every((line) => visibleWidth(line) <= 12)).toBe(true);
		expect(collapsedOutput).toContain("command 8");
		expect(collapsedOutput).not.toContain("command 1");
		expect(state).toHaveProperty("startedAt");

		const updated = renderShellCall(
			{ command: `${firstCommand}\ncommand 9` },
			theme,
			{ expanded: false, executionStarted: true, lastComponent: collapsed, state },
		);
		expect(updated).toBe(collapsed);
		expect(updated.render(12).join("\n")).toContain("command 9");

		const expanded = renderShellCall(
			{ command: `${firstCommand}\ncommand 9` },
			theme,
			{ expanded: true, executionStarted: true, lastComponent: updated, state },
		);
		const expandedLines = expanded.render(12);
		const expandedOutput = expandedLines.join("\n");
		expect(expandedLines.every((line) => visibleWidth(line) <= 12)).toBe(true);
		expect(expandedOutput).toContain("command 1");
		expect(expandedOutput).toContain("command 9");
	});

	it.skipIf(process.platform !== "win32")("Windows PATH 大小写保持单一环境变量并保留原路径", async () => {
		const config = await loadShellToolsConfig();
		process.env.Path = ["C:\\Existing\\bin", "c:\\existing\\bin"].join(path.delimiter);
		const environment = buildExecutionEnvironment({ sessionId: "windows-session" }, config.environment, undefined, path.join(workspace, "bin"));
		const pathKeys = Object.keys(environment).filter((key) => key.toLowerCase() === "path");
		const pathKey = pathKeys[0];
		if (pathKey === undefined) throw new Error("PATH was not constructed");

		expect(pathKeys).toHaveLength(1);
		expect(environment[pathKey]).toContain("C:\\Existing\\bin");
	});

	it("扩展每次 execute 重新读取 session、model 和 thinking metadata", async () => {
		process.env.PI_SESSION_ID = "stale-session";
		process.env.PI_SESSION_FILE = "stale.jsonl";
		process.env.PI_PROVIDER = "stale-provider";
		process.env.PI_MODEL = "stale-model";
		process.env.PI_REASONING_LEVEL = "stale-level";
		const tool = registeredShellTool("bash");
		let state: {
			id: string;
			file?: string;
			model?: { provider: string; id: string };
			thinking?: string;
		} = {
			id: "session-1",
			file: sessionFileOne,
			model: { provider: "provider-1", id: "model-1" },
			thinking: "high",
		};
		const context = {
			cwd: workspace,
			sessionManager: {
				getSessionId: () => state.id,
				getSessionFile: () => state.file,
				getBranch: () => [],
			},
			get model() { return state.model; },
			get thinkingLevel() { return state.thinking; },
		};
		const command = "node -e \"process.stdout.write([process.env.PI_SESSION_ID,process.env.PI_SESSION_FILE,process.env.PI_PROVIDER,process.env.PI_MODEL,process.env.PI_REASONING_LEVEL].join('|'))\"";
		const execute = tool.execute;
		const updates: Array<{ details: unknown }> = [];
		const first = await execute("tool:extension-1", { command }, undefined, (partial: { details: unknown }) => updates.push(partial), context as Parameters<typeof execute>[4]);
		expect(updates.length).toBeGreaterThan(0);
		expect(updates.every((partial) => partial.details === undefined)).toBe(true);
		state = { id: "session-2", thinking: "low" };
		const second = await execute("tool:extension-2", { command }, undefined, undefined, context as Parameters<typeof execute>[4]);

		expect(first.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("session-1||provider-1|model-1|high") });
		expect(first.details).toMatchObject({ status: "exited", exit_code: 0, output_state: "complete" });
		expect(second.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("session-2||||low") });
	});

	it("默认环境策略过滤常见 API key", async () => {
		process.env.OPENAI_API_KEY = "secret-key";
		const result = await runTool('test -z "$OPENAI_API_KEY"');
		expect(result.isError).toBe(false);
	});

	it("按配置过滤继承环境并控制 PI_SESSION_FILE 暴露", async () => {
		process.env.GITHUB_TOKEN = "secret-token";
		process.env.BASH_SAFE_VALUE = "visible";
		const file = path.join(workspace, "shell-tools.jsonc");
		process.env.PI_SHELL_TOOLS_CONFIG = file;
		const pattern = process.platform === "win32" ? "^github_token$" : "^GITHUB_TOKEN$";
		await writeFile(file, JSON.stringify({ environment: { remove_name_regex: [pattern] } }));
		const config = await loadShellToolsConfig();
		const session = { sessionId: "session", sessionFile: "/private/session.jsonl" };
		const environment = buildExecutionEnvironment(session, config.environment, undefined, path.join(workspace, "bin"));

		expect(environment.GITHUB_TOKEN).toBeUndefined();
		expect(environment.BASH_SAFE_VALUE).toBe("visible");
		expect(environment.PI_SESSION_ID).toBe("session");
		expect(environment.PI_SESSION_FILE).toBeUndefined();
		config.environment.expose_pi_session_file = true;
		const exposed = buildExecutionEnvironment(session, config.environment, undefined, path.join(workspace, "bin"));
		expect(exposed.PI_SESSION_FILE).toBe("/private/session.jsonl");
	});

	it("虚拟环境优先于托管工具路径，并清除冲突的 PYTHONHOME", async () => {
		const config = await loadShellToolsConfig();
		const virtualEnv = await createFakeVirtualEnvironment(".venv");
		const managedBin = path.join(workspace, "pi-agent", "bin");
		process.env.PYTHONHOME = path.join(workspace, "global-python-home");
		const env = buildExecutionEnvironment({ sessionId: "test" }, config.environment, virtualEnv.root, managedBin);
		const searchPath = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1];
		expect(searchPath?.split(path.delimiter).slice(0, 2)).toEqual([virtualEnv.bin, managedBin]);
		expect(env).toMatchObject({ VIRTUAL_ENV: virtualEnv.root, PIP_REQUIRE_VIRTUALENV: "1" });
		expect(env.PYTHONHOME).toBeUndefined();
	});

	it("多个虚拟环境同时存在时，Bash 使用配置中靠前的路径", async () => {
		await createFakeVirtualEnvironment(".venv");
		const configuredVirtualEnv = await createFakeVirtualEnvironment("custom-venv");
		const configPath = path.join(workspace, "shell-tools.jsonc");
		await writeFile(configPath, JSON.stringify({ python_venv_paths: ["missing", "custom-venv", ".venv"] }));
		process.env.PI_SHELL_TOOLS_CONFIG = configPath;
		const result = await runTool('node -p "process.env.VIRTUAL_ENV"');
		expect(result.content[0]?.text).toContain(configuredVirtualEnv.root);
	});

	it("项目 venv 缺少解释器时，Bash 继承已激活的环境", async () => {
		const active = await createFakeVirtualEnvironment("active-venv");
		process.env.VIRTUAL_ENV = active.root;
		await mkdir(path.join(workspace, ".venv"));
		await writeFile(path.join(workspace, ".venv", "pyvenv.cfg"), "home = /usr/bin\n");
		const result = await runTool('node -p "process.env.VIRTUAL_ENV"');
		expect(result.structuredContent).toMatchObject({ exit_code: 0, output: `${active.root}\n` });
	});

	it.skipIf(process.platform === "win32")("真实本地后端优先解析虚拟环境中的 python/pip 变体", async () => {
		const virtualEnv = await createFakeVirtualEnvironment(".venv");
		for (const executable of ["python", "python3", "pip", "pip3"]) {
			const file = path.join(virtualEnv.bin, executable);
			await writeFile(file, `#!/bin/sh\necho venv-${executable}\n`);
			await chmod(file, 0o700);
		}

		const result = await runTool("python && python3 && pip && pip3");
		expect(result.isError).toBe(false);
		for (const executable of ["python", "python3", "pip", "pip3"]) expect(result.content[0]?.text).toContain(`venv-${executable}`);
	});

	it("原样传递正则转义和 Windows 反斜杠路径", async () => {
		const result = await runTool(String.raw`printf '%s\n' '^\s+\w+\(' 'C:\temp\file.ts'`);
		expect(result.content[0]?.text).toContain(String.raw`^\s+\w+\(` + "\n" + String.raw`C:\temp\file.ts`);
	});

	it.skipIf(process.platform === "win32")("执行已加载 skill 中未引用、单引号和带空格双引号的脚本路径", async () => {
		const skillRoot = path.join(workspace, "skill root's");
		const scripts = path.join(skillRoot, "scripts");
		const directScript = path.join(scripts, "run.sh");
		const spacedScript = path.join(scripts, "run task.sh");
		await mkdir(scripts, { recursive: true });
		await writeFile(directScript, "#!/bin/sh\nprintf 'skill-%s\\n' \"$1\"\n");
		await chmod(directScript, 0o700);
		await writeFile(spacedScript, "#!/bin/sh\nprintf 'skill-%s\\n' \"$1\"\n");
		const result = await runTool("test -d skill://demo && skill://demo/scripts/run.sh direct && bash 'skill://demo/scripts/run.sh' single && bash \"skill://demo/scripts/run task.sh\" double", loadedSkill(skillRoot));

		expect(result.details).toMatchObject({ status: "exited", exit_code: 0 });
		for (const label of ["direct", "single", "double"]) expect(result.content[0]?.text).toContain(`skill-${label}`);
		expect(result.content[0]?.text).not.toContain(skillRoot);
	});

	it("普通调用不读取技能分支，同一命令的多个定位符共用一次分支快照", async () => {
		const getBranch = vi.fn(() => loadedSkill(workspace));
		const ctx = { cwd: workspace, sessionManager: { getSessionId: () => path.basename(workspace), getSessionFile: () => undefined, getBranch } };
		const tool = registeredShellTool("bash");
		const run = (command: string) => tool.execute("locators", { command }, undefined, undefined, ctx);
		expect((await run("printf plain")).content[0]?.text).toContain("plain");
		expect(getBranch).not.toHaveBeenCalled();

		for (const name of ["intro", "usage"]) await writeFile(path.join(workspace, `${name}.md`), `${name}\n`);
		const result = await run("cat skill://demo/intro.md skill://demo/usage.md - <<'EOF'\nSee skill://demo/examples\nEOF");
		expect(result.structuredContent).toMatchObject({ exit_code: 0, output: "intro\nusage\nSee skill://demo/examples\n" });
		expect(getBranch).toHaveBeenCalledTimes(1);
	});

	it("拒绝未加载、格式错误和动态拼接的 skill 路径且不执行命令", async () => {
		const skillRoot = path.join(workspace, "demo");
		await mkdir(skillRoot, { recursive: true });
		await writeFile(path.join(skillRoot, "script.sh"), "echo no\n");

		const branch = loadedSkill(skillRoot);
		const unloaded = await runTool("bash skill://demo/script.sh");
		const malformed = await runTool("bash skill://demo/../script.sh", branch);
		const dynamic = await runTool('bash skill://demo/script.sh "skill://demo/$SCRIPT"', branch);

		expect(unloaded.content[0]?.text).toContain('code="SKILL_RESOURCE_ACCESS_DENIED"');
		expect(malformed.content[0]?.text).toContain('code="INVALID_SKILL_RESOURCE"');
		expect(dynamic.content[0]?.text).toContain('code="INVALID_SKILL_RESOURCE"');
		for (const result of [unloaded, malformed, dynamic]) {
			expect(result.details).toMatchObject({ status: "exited", exit_code: 126 });
		}
	});

	it("Bash 配置只接受执行设置", async () => {
		const file = path.join(workspace, "shell-tools.jsonc");
		process.env.PI_SHELL_TOOLS_CONFIG = file;

		await writeFile(file, JSON.stringify({ policy: { default_action: "deny" } }));
		await expect(loadShellToolsConfig()).rejects.toThrow();

		await writeFile(file, JSON.stringify({ environment: { remove_name_regex: ["("] } }));
		await expect(loadShellToolsConfig()).rejects.toMatchObject({ name: "ConfigError", details: { regex: "(" } });
	});

	it("stdout/stderr 按事件顺序写入日志并保留非零退出码", async () => {
		const result = await runBash(workspace, "echo out; echo err >&2; exit 3");
		expect(result.details.status).toBe("exited");
		expect(result.details.exit_code).toBe(3);
		if (!result.details.full_output_path) throw new Error("missing log path");
		expect(await readFile(result.details.full_output_path, "utf8")).toBe("out\nerr\n");
		expect(result.structuredContent).toMatchObject({ exit_code: 3, full_output_path: result.details.full_output_path });
		expect(result.content).not.toContain("full=");
		if (process.platform !== "win32") expect((await stat(result.details.full_output_path)).mode & 0o777).toBe(0o600);
	});

	it("真实后端区分超时和用户取消，保留已有输出", async () => {
		const command = 'node -e "console.log(\'started\'); setInterval(() => {}, 1000)"';
		const timedOut = await runBash(workspace, command, { timeout: 0.5 });
		expect(timedOut.details.status).toBe("timed_out");
		expect(timedOut.details.shell_exit_after_seconds).toBeUndefined();
		expect(timedOut.structuredContent).toMatchObject({ status: "timed_out", exit_code: null });
		expect(timedOut.content).toContain("started");

		const controller = new AbortController();
		const aborted = await runBash(workspace, command, {
			timeout: 5, signal: controller.signal,
			onUpdate: () => controller.abort(),
		});
		expect(aborted.details.status).toBe("aborted");
		expect(aborted.content).toContain("started");
		expect(aborted.structuredContent).toMatchObject({ status: "aborted", exit_code: null });
	});

	it.skipIf(process.platform === "win32")("shell 已退出但后台持续输出导致超时，保留退出码和退出时间", async () => {
		const result = await runBash(workspace, "(for i in {1..100}; do printf 'background\\n'; sleep 0.05; done) & exit 7", { timeout: 0.5 });
		expect(result.details).toMatchObject({ status: "timed_out", exit_code: 7, shell_exit_after_seconds: expect.any(Number) });
		expect(result.structuredContent).toMatchObject({
			status: "timed_out", exit_code: 7, shell_exit_after_seconds: result.details.shell_exit_after_seconds,
		});
		expect(result.content).toContain("shell_exit=7");
		expect(result.content).toContain("background_output=true");
		expect(result.structuredContent.output).toContain("background\n");
		expect(result.structuredContent.output).not.toContain("shell_exit=");
		if (!result.details.full_output_path) throw new Error("missing log path");
		expect(await readFile(result.details.full_output_path, "utf8")).toBe(result.structuredContent.output);
	});

	it("成功的短输出原样返回，日志不留在磁盘上", async () => {
		const result = await runBash(workspace, "printf '检查完成\\n'");
		expect(result.content).toMatch(/output=complete\]\n检查完成\n$/);
		expect(result.structuredContent).toMatchObject({ output: "检查完成\n", truncated: false });
		expect(result.details.full_output_path).toBeUndefined();
		await expect(stat(path.join(shellOutputDirectory(), "session", "capture.log"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("onUpdate 首次立即发送、后续按 100ms 合并，结束时取消待发送更新", async () => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		const updates: string[] = [];
		const started = deferredVoid();
		const complete = deferredVoid();
		try {
			const executing = runBash(workspace, "build", {
				onUpdate: content => updates.push(content),
				async exec(_command, _cwd, { onData }) {
					const line = Buffer.from("编译\n");
					onData(line.subarray(0, 4));
					onData(line.subarray(4));
					started.resolve();
					await complete.promise;
					onData(Buffer.from("完成\n"));
					return { exitCode: 0 };
				},
			});
			await started.promise;
			expect(updates).toHaveLength(1);
			expect(updates[0]).toMatch(/\n\n编$/);
			await vi.advanceTimersByTimeAsync(99);
			expect(updates).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(updates).toHaveLength(2);
			expect(updates[1]).toContain("编译\n");
			complete.resolve();
			const result = await executing;
			expect(result.content).toContain("编译\n完成\n");
			await vi.advanceTimersByTimeAsync(500);
			expect(updates).toHaveLength(2);
		} finally {
			complete.resolve();
			vi.useRealTimers();
		}
	});

	it("实时输出在控制字符可见化后仍满足字节预算", async () => {
		const updates: string[] = [];
		await writeFile(path.join(workspace, "data.bin"), Buffer.alloc(1_024, 1));
		await runBash(workspace, "cat data.bin", { limits: { live_output_bytes: 1_024 }, onUpdate: text => updates.push(text) });
		expect(updates.length).toBeGreaterThan(0);
		for (const update of updates) {
			const body = update.slice(update.indexOf("\n\n") + 2);
			expect(Buffer.byteLength(body)).toBeLessThanOrEqual(1_024);
			expect(body).toContain("\\x01");
		}
	});
});

async function createFakeVirtualEnvironment(directory: string): Promise<{ root: string; bin: string }> {
	const root = path.join(workspace, directory);
	const bin = path.join(root, process.platform === "win32" ? "Scripts" : "bin");
	const interpreter = path.join(bin, process.platform === "win32" ? "python.exe" : "python");
	await mkdir(bin, { recursive: true });
	await writeFile(path.join(root, "pyvenv.cfg"), "home = /usr/bin\n");
	await writeFile(interpreter, "");
	await chmod(interpreter, 0o700);
	return { root, bin };
}

function runTool(command: string, branch: SessionEntry[] = []) {
	const tool = registeredShellTool("bash");
	return tool.execute("tool:1", { command }, undefined, undefined, {
		cwd: workspace, sessionManager: { getSessionId: () => "bash-test", getSessionFile: () => undefined, getBranch: () => branch },
	});
}
