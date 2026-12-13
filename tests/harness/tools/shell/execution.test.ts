import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { beforeEach, describe, expect, it } from "vitest";
import type { SessionEntry } from "../../../../src/harness/session/history/types.ts";
import { compile } from "@earendil-works/pi-schema";

import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { createTestSession } from "../../../helpers/session-manager.ts";
import { shellOutputDirectory } from "../../../../src/harness/platform/storage/paths.ts";
import { loadShellToolsConfig } from "../../../../src/harness/tools/shell/runtime/config.ts";
import { loadedSkill, registeredShellTool, runBash, useShellWorkspace } from "./fixture.ts";
import { preserveEnv } from "../../../helpers/lifecycle.ts";

let workspace: string;
const temp = useShellWorkspace("o-pi-bash-test-");
preserveEnv("PYTHONHOME", "VIRTUAL_ENV", "PI_MODEL", "OPENAI_API_KEY", "BASH_SAFE_VALUE", "PATH");

beforeEach(() => {
	workspace = temp.path;
});

describe("bash tool execution", () => {
	it.each(["missing-opi-bash", "./my-bash", "sh"])("工具和手动命令都拒绝无效 bash_path %s，不回退", async bash_path => {
		await writeFile(path.join(workspace, "agent/configs/shell-tools.jsonc"), JSON.stringify({ bash_path }));
		await expect(runTool("printf fallback")).rejects.toThrow("bash_path");
		await expect(runManual("printf fallback")).rejects.toThrow("bash_path");
	});

	it.skipIf(process.platform === "win32")("工具和手动命令均使用配置的 Bash 包装程序", async () => {
		const dir = path.join(workspace, "custom tools");
		await mkdir(dir);
		const wrapper = path.join(dir, "my-bash");
		await writeFile(wrapper, '#!/bin/sh\nprintf "custom:"\nexec bash "$@"\n', { mode: 0o700 });
		process.env.PATH = [dir, process.env.PATH].join(path.delimiter);
		const config = path.join(workspace, "agent/configs/shell-tools.jsonc");
		await writeFile(config, JSON.stringify({ bash_path: "my-bash" }));
		expect((await runTool("printf tool")).structuredContent).toMatchObject({ output: "custom:tool" });
		await writeFile(config, JSON.stringify({ bash_path: wrapper }));
		expect(await runManual("printf manual")).toBe("custom:manual");
	});

	it("按命令退出码标记工具调用成败", async () => {
		await expect(runTool("exit 7")).resolves.toMatchObject({ isError: true });
		await expect(runTool("printf ok")).resolves.toMatchObject({ isError: false });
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
		const ctx = { cwd: workspace, sessionManager: { getSessionId: () => "workdir", getSessionFile: () => path.join(workspace, "session.jsonl"), getBranch: () => [] } };
		const run = (params: { command: string; workdir?: string }) => tool.execute("tool:workdir", params, undefined, undefined, ctx);

		const nested = await run({ command: 'node -p "process.cwd()"', workdir: "packages/app" });
		const fallback = await run({ command: 'node -p "process.cwd()"' });

		expect(nested.content[0]?.text).toContain(`${sub}\n`);
		expect(fallback.content[0]?.text).toContain(`${workspace}\n`);
	});

	it("子进程只收到允许继承的变量和本次会话元数据", async () => {
		process.env.PI_MODEL = "stale-model";
		process.env.OPENAI_API_KEY = "secret-key";
		process.env.BASH_SAFE_VALUE = "visible";
		const tool = registeredShellTool("bash");
		const command = 'printf "%s\\n" "$PI_SESSION_ID|$PI_SESSION_FILE|$PI_PROVIDER|$PI_MODEL|$PI_REASONING_LEVEL|$OPENAI_API_KEY|$BASH_SAFE_VALUE"';
		const run = (id: string, thinkingLevel: string, model?: { provider: string; id: string }) => tool.execute(id, { command }, undefined, undefined, {
			cwd: workspace, model, thinkingLevel, sessionManager: { getSessionId: () => id, getSessionFile: () => `${id}.jsonl`, getBranch: () => [] },
		});

		const first = await run("first", "high", { provider: "provider-1", id: "model-1" });
		expect(first.structuredContent).toMatchObject({ output: "first||provider-1|model-1|high||visible\n", exit_code: 0 });

		const file = path.join(workspace, "agent", "configs", "shell-tools.jsonc");
		const pattern = process.platform === "win32" ? "^bash_safe_value$" : "^BASH_SAFE_VALUE$";
		await writeFile(file, JSON.stringify({ environment: { remove_name_regex: ["^OPENAI_API_KEY$", pattern], expose_pi_session_file: true } }));
		const second = await run("second", "low");
		expect(second.structuredContent).toMatchObject({ output: "second|second.jsonl|||low||\n", exit_code: 0 });
	});

	it("手动命令和工具激活同一 venv，仅工具过滤用户环境变量", async () => {
		process.env.PYTHONHOME = path.join(workspace, "global-python-home");
		await createFakeVirtualEnvironment(".venv");
		const configuredVirtualEnv = await createFakeVirtualEnvironment("custom-venv");
		const configPath = path.join(workspace, "agent", "configs", "shell-tools.jsonc");
		process.env.BASH_SAFE_VALUE = "manual";
		await writeFile(configPath, JSON.stringify({ python_venv_paths: ["missing", "custom-venv", ".venv"], environment: { remove_name_regex: ["^BASH_SAFE_VALUE$"] } }));
		const check = `node -p "[process.env.VIRTUAL_ENV, process.env.PIP_REQUIRE_VIRTUALENV, process.env.PYTHONHOME, process.env.BASH_SAFE_VALUE, process.env.PATH].join('|')"`;
		expect(await runManual(check)).toContain(`${configuredVirtualEnv.root}|1||manual|`);
		const result = await runTool(check);
		expect(result.structuredContent).toMatchObject({ exit_code: 0, output: expect.stringContaining(`${configuredVirtualEnv.root}|1|||`) });
		expect(result.structuredContent).toMatchObject({ output: expect.stringContaining([configuredVirtualEnv.bin, path.join(workspace, "agent", "bin")].join(path.delimiter)) });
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

	it("多文件命令只解析实际参数里的技能定位符，保留输入正文", async () => {
		for (const name of ["intro", "usage"]) await writeFile(path.join(workspace, `${name}.md`), `${name}\n`);
		const result = await runTool("cat skill://demo/intro.md skill://demo/usage.md - <<'EOF'\nSee skill://demo/examples\nEOF", loadedSkill(workspace));
		expect(result.structuredContent).toMatchObject({ exit_code: 0, output: "intro\nusage\nSee skill://demo/examples\n" });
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
		const file = path.join(workspace, "agent", "configs", "shell-tools.jsonc");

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

	it.skipIf(process.platform === "win32")("后台占用输出管道但保持静默时按 shell 退出码结束", async () => {
		const result = await runBash(workspace, "(sleep 1) & exit 7", { timeout: 0.5 });
		expect(result.details).toMatchObject({ status: "exited", exit_code: 7 });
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

	it("运行中推送有界的可读预览，命令结束后不再推送", async () => {
		const updates: string[] = [];
		await writeFile(path.join(workspace, "data.bin"), Buffer.alloc(128 * 1024, 1));
		const result = await runBash(workspace, "cat data.bin; printf 'done\\n'", { limits: { live_output_bytes: 1_024 }, onUpdate: text => updates.push(text) });
		expect(result.structuredContent.output.endsWith("done\n")).toBe(true);
		const count = updates.length;
		expect(count).toBeGreaterThan(0);
		expect(updates[0]).toContain("\\x01");
		for (const update of updates) {
			const body = update.slice(update.indexOf("\n\n") + 2);
			expect(Buffer.byteLength(body)).toBeLessThanOrEqual(1_024);
		}
		await delay(150);
		expect(updates).toHaveLength(count);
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

async function runManual(command: string) {
	const chunks: Buffer[] = [];
	const { shell } = localSession({ sharedLsp: true }).openTools();
	await shell.runUserBash(command, { cwd: workspace, sessionManager: createTestSession(workspace),
		model: undefined, thinkingLevel: "off", signal: undefined, isProjectTrusted: () => false }, chunk => chunks.push(chunk));
	return Buffer.concat(chunks).toString();
}

function runTool(command: string, branch: SessionEntry[] = []) {
	const tool = registeredShellTool("bash");
	return tool.execute("tool:1", { command }, undefined, undefined, {
		cwd: workspace, sessionManager: { getSessionId: () => "bash-test", getSessionFile: () => path.join(workspace, "session.jsonl"), getBranch: () => branch },
	});
}
