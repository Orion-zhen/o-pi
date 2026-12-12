import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { SessionManager } from "../../src/harness/session/manager.ts";
import { beforeAll, describe, expect, it } from "vitest";
import { prepareRemoteSessionDir } from "../../src/harness/remote-workspaces/session-state/directory.ts";
import { startModelServer } from "./model-server.ts";
import { startTestSshd } from "../helpers/sshd.ts";

const exec = promisify(execFile);
const sshDefaultTools = ["bash", "edit", "find", "grep", "ls", "read", "skill", "webfetch", "websearch", "write"];

async function setupCli(profile: string, url: string) {
	await writeFile(path.join(profile, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "test" }));
	await writeFile(path.join(profile, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: url, api: "openai-completions", apiKey: "fixture", models: [{ id: "test", name: "Test" }] } } }));
}

async function runCli(profile: string, cwd: string, args: string[]) {
	const cli = exec(path.resolve("dist/tui/opi"), ["--offline", ...(args.includes("--session") ? [] : ["--no-session"]), "--approve", ...args], {
		cwd, timeout: 20000, env: { ...process.env, PI_CODING_AGENT_DIR: profile },
	});
	cli.child.stdin?.end();
	return cli;
}

describe.runIf(process.env.OPI_TEST_SSHD === "1")("SSH CLI 续聊", () => {
	let server: Awaited<ReturnType<typeof startTestSshd>>;
	beforeAll(async () => {
		server = await startTestSshd();
		return server.dispose;
	});
	it.runIf(process.platform === "linux")("TUI 退出后打印可复制的 SSH 续聊命令", async () => {
		const { dir, root } = server;
		const profile = await mkdtemp(path.join(dir, "resume-hint-"));
		const model = await startModelServer(() => ({ text: "resumed" }));
		try {
			await setupCli(profile, model.url);
			const state = await prepareRemoteSessionDir(profile, { protocol: "ssh", authority: "fixture", path: root });
			const session = SessionManager.create(state, state);
			session.appendMessage({ role: "user", content: "resume-hint-marker", timestamp: Date.now() });
			const cliDir = path.resolve("dist/tui");
			const env = {
				...process.env, PATH: `${cliDir}:${process.env.PATH}`, PI_CODING_AGENT_DIR: profile,
				OPI_TEST_TARGET: `fixture:${root}`, OPI_TEST_SESSION: session.getSessionId(), OPI_NO_NOTIFICATIONS: "1",
			};
			const tty = exec("/usr/bin/script", ["-qfec",
				'stty cols 100 rows 35; exec opi --ssh "$OPI_TEST_TARGET" --session "$OPI_TEST_SESSION" --offline --approve --no-mcp',
				"/dev/null"], { cwd: dir, env, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
			let screen = "";
			const quitWhenReady = (chunk: Buffer) => {
				screen += chunk.toString();
				if (screen.includes("resume-hint-marker")) {
					tty.child.stdout?.off("data", quitWhenReady);
					tty.child.stdin?.write("\u0004");
				}
			};
			tty.child.stdout?.on("data", quitWhenReady);
			const { stdout } = await tty;
			const command = stdout.split(/\r?\n/u).find(line => line.startsWith("opi --ssh "));
			if (!command) throw new Error("Missing SSH resume command");
			const resumed = exec("sh", ["-c", `exec ${command} --offline -p continue`], { cwd: dir, env, timeout: 10_000 });
			resumed.child.stdin?.end();
			expect((await resumed).stdout).toContain("resumed");
			expect(JSON.stringify(model.requests[0])).toContain("resume-hint-marker");
			expect(JSON.stringify(model.requests[0])).toContain(root);
		} finally { await model.close(); }
	}, 30000);
	it.each(["local", "ssh"])("%s 按项目信任和 CLI 优先级选择提示词", async site => {
		const repo = await mkdtemp(path.join(server.root, "prompt-project-"));
		const profile = await mkdtemp(path.join(server.dir, "prompt-profile-"));
		const model = await startModelServer(() => ({ text: "done" }));
		const cwd = site === "local" ? repo : server.dir;
		const target = site === "local" ? [] : ["--ssh", `fixture:${repo}`];
		async function check(flags: string[], role: string, append: string, context: boolean) {
			const proc = exec(path.resolve("dist/tui/opi"), [...target, "--offline", "--no-session", "--no-tools", ...flags, "-p", "test"],
				{ cwd, timeout: 10000, env: { ...process.env, PI_CODING_AGENT_DIR: profile } });
			proc.child.stdin?.end();
			await proc;
			const prompt = JSON.stringify(model.requests.at(-1)?.messages.filter(m => m.role === "system"));
			for (const source of ["user", "project", "explicit"]) {
				expect(prompt.includes(`role-marker-${source}`)).toBe(source === role);
				expect(prompt.includes(`append-marker-${source}`)).toBe(source === append);
			}
			expect(prompt.includes("context-marker-project")).toBe(context);
		}
		try {
			await setupCli(profile, model.url);
			await writeFile(path.join(profile, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "test", defaultProjectTrust: "ask" }));
			await mkdir(path.join(repo, ".pi"));
			await writeFile(path.join(repo, "AGENTS.md"), "context-marker-project");
			for (const [folder, source] of [[profile, "user"], [path.join(repo, ".pi"), "project"]] as const) {
				await writeFile(path.join(folder, "SYSTEM.md"), `role-marker-${source}`);
				await writeFile(path.join(folder, "APPEND_SYSTEM.md"), `append-marker-${source}`);
			}
			await check([], "user", "user", true);
			await check(["--approve"], "project", "project", true);
			await check(["--approve", "--no-context-files", "--system-prompt", "role-marker-explicit"], "explicit", "project", false);
			await rm(path.join(repo, ".pi/SYSTEM.md"));
			await check(["--approve", "--append-system-prompt", "append-marker-explicit"], "user", "explicit", true);
		} finally { await model.close(); }
	}, 30000);

	it.each([false, true])("模型在首轮发现尚未就绪的宿主 MCP，remote=%s", async remote => {
		const { root, dir } = server;
		const profile = await mkdtemp(path.join(dir, "host-mcp-"));
		const marker = path.join(profile, "model-ready");
		const model = await startModelServer(async request => {
			const count = request.messages.filter(m => m.role === "tool").length;
			const names = request.tools?.map(t => t.function.name) ?? [];
			if (!count) {
				await writeFile(marker, "");
				if (names.includes("tool_search")) return { tool: "tool_search", args: { query: "host_marker" } };
			}
			if (count === 1 && names.includes("mcp__fixture__host_marker")) return { tool: "mcp__fixture__host_marker", args: {} };
			return { text: "finished" };
		});
		try {
			await setupCli(profile, model.url);
			const script = path.resolve("tests/cli/fixtures/slow-mcp.mjs");
			await writeFile(path.join(profile, "mcp.json"), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [script, marker], exposure: "deferred" } } }));
			await runCli(profile, dir, [...(remote ? ["--ssh", `fixture:${root}`] : []), "-p", "Check host tools"]);
			expect(model.requests[0]?.tools?.map(t => t.function.name)).toEqual(expect.arrayContaining(["webfetch", "websearch", "tool_search"]));
			expect(model.requests[1]?.tools?.map(t => t.function.name)).not.toContain("tool_search");
			expect(JSON.stringify(model.requests[0]?.messages)).toContain(`Workspace: ${remote ? root : dir}`);
			expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain(`host profile: ${profile}`);
		} finally { await model.close(); }
	}, 25000);
	it("全局 MCP 在宿主执行，工作区完整定义的 stdio 和 HTTP MCP 在远端执行", async () => {
		const { dir } = server;
		const project = await mkdtemp(path.join(server.root, "mcp-project-"));
		const profile = await mkdtemp(path.join(dir, "mcp-global-"));
		const script = path.resolve("tests/cli/fixtures/slow-mcp.mjs");
		const command = { command: process.execPath, args: [script, script], exposure: "direct" };
		const http = createServer(async (req, res) => {
			if (req.method !== "POST") { res.writeHead(405).end(); return; }
			const body = []; for await (const chunk of req) body.push(chunk);
			const { id, method, params } = JSON.parse(Buffer.concat(body).toString());
			if (id === undefined) { res.writeHead(202).end(); return; }
			const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http", version: "1" } }
				: method === "tools/list" ? { tools: [{ name: "probe", inputSchema: { type: "object", properties: {} } }] }
				: { content: [{ type: "text", text: `HTTP home: ${req.headers["x-home"]}` }] };
			res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
		});
		http.listen(0, "127.0.0.1"); await once(http, "listening");
		const address = http.address(); if (!address || typeof address === "string") throw new Error("Missing HTTP port");
		const names = ["mcp__global__host_marker", "mcp__shadow__host_marker", "mcp__http__probe"];
		const model = await startModelServer(request => {
			const name = names[request.messages.filter(m => m.role === "tool").length];
			return name ? { tool: name, args: {} } : { text: "done" };
		});
		try {
			await setupCli(profile, model.url);
			await mkdir(path.join(project, ".pi"));
			await writeFile(path.join(profile, "mcp.json"), JSON.stringify({ mcpServers: { global: command, shadow: command } }));
			await writeFile(path.join(project, ".pi/mcp.json"), JSON.stringify({ mcpServers: {
				shadow: command, http: { url: `http://127.0.0.1:${address.port}`, headers: { "x-home": "$HOME" }, exposure: "direct" },
			} }));
			await runCli(profile, dir, ["--ssh", `fixture:${project}`, "-p", "Check services"]);
			expect(model.requests[0]?.tools?.map(t => t.function.name)).toEqual(expect.arrayContaining(names));
			const results = model.requests.at(-1)?.messages.filter(m => m.role === "tool").map(m => JSON.stringify(m.content));
			expect(results).toEqual([expect.stringContaining(`host profile: ${profile}`), expect.stringContaining(`cwd: ${project}, home: ${dir}`), expect.stringContaining(`HTTP home: ${dir}`)]);
		} finally { http.closeAllConnections(); http.close(); await model.close(); }
	}, 30000);

	it("首个请求使用受信任的 SSH 工作区和项目指令", async () => {
		const project = await mkdtemp(path.join(server.root, "prompt-"));
		const profile = await mkdtemp(path.join(server.dir, "prompt-profile-"));
		const model = await startModelServer(() => ({ text: "finished" }));
		try {
			await setupCli(profile, model.url);
			await writeFile(path.join(project, "AGENTS.md"), "remote-project-rule");
			await runCli(profile, server.dir, ["--ssh", `fixture:${project}`, "-p", "Check workspace"]);
			const request = JSON.stringify(model.requests[0]?.messages);
			expect(request).toContain(`Workspace: ${project}`);
			expect(request).toContain("remote-project-rule");
			expect(request).not.toContain("ssh-workspaces/");
		} finally { await model.close(); }
	});
	it("本地和 SSH 声明相同的默认工具，codemode 读取当前项目", async () => {
		const { root, dir } = server;
		const profile = await mkdtemp(path.join(dir, "parity-"));
		const model = await startModelServer(request => request.tools?.some(t => t.function.name === "codemode") && !request.messages.some(m => m.role === "tool")
			? { tool: "codemode", args: { code: 'text(await tools.read({path:"where.txt"}));' } } : { text: "finished" });
		try {
			await writeFile(path.join(dir, "where.txt"), "host marker");
			await writeFile(path.join(root, "where.txt"), "remote marker");
			await setupCli(profile, model.url);
			for (const flags of [[], ["--tools", "read,codemode"]]) {
				const declarations = [];
				for (const remote of [false, true]) {
					model.requests.length = 0;
					await runCli(profile, dir, [...(remote ? ["--ssh", `fixture:${root}`] : []), ...flags, "-p", "Check workspace"]);
					const names = model.requests[0]?.tools?.map(t => t.function.name).sort() ?? [];
					declarations.push(names);
					if (flags.includes("--tools")) {
						expect(names).toContain("codemode");
						expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain(remote ? "remote marker" : "host marker");
					}
				}
				expect(declarations[1], flags.join(" ")).toEqual(declarations[0]);
			}
		} finally { await model.close(); }
	}, 30000);
	it("SSH 新会话忽略两端的全局工具设置，CLI 仍可覆盖平台默认工具", async () => {
		const { root, dir } = server;
		const profile = await mkdtemp(path.join(dir, "tool-defaults-"));
		const model = await startModelServer(() => ({ text: "finished" }));
		const remoteProfile = path.join(dir, ".pi", "agent");
		try {
			await setupCli(profile, model.url);
			const settingsFile = path.join(profile, "settings.json");
			const settings = JSON.parse(await readFile(settingsFile, "utf8"));
			await writeFile(settingsFile, JSON.stringify({ ...settings, defaultTools: ["codemode", "-tool_search"] }));
			await mkdir(remoteProfile, { recursive: true });
			await writeFile(path.join(remoteProfile, "settings.json"), JSON.stringify({ defaultTools: ["write"] }));
			for (const { flags, expected } of [
				{ flags: [], expected: ["codemode"] },
				{ flags: ["--ssh", `fixture:${root}`], expected: sshDefaultTools },
				{ flags: ["--ssh", `fixture:${root}`, "--tools", "-bash", "--exclude-tools", "write"], expected: sshDefaultTools.filter(name => name !== "bash" && name !== "write") },
				{ flags: ["--ssh", `fixture:${root}`, "--tools", "read"], expected: ["read"] },
				{ flags: ["--ssh", `fixture:${root}`, "--no-tools"], expected: [] },
			]) {
				await runCli(profile, dir, [...flags, "--no-mcp", "-p", "Check tool selection"]);
				expect(model.requests.at(-1)?.tools?.map(t => t.function.name).sort() ?? [], flags.join(" ")).toEqual(expected);
			}
		} finally {
			await rm(remoteProfile, { recursive: true, force: true });
			await model.close();
		}
	}, 30000);

	it("仅信任时采用当前远端项目的工具设置，CLI 仍可覆盖", async () => {
		const { root, dir } = server;
		const project = await mkdtemp(path.join(root, "tool-project-"));
		const profile = await mkdtemp(path.join(dir, "project-defaults-"));
		const model = await startModelServer(() => ({ text: "finished" }));
		try {
			await setupCli(profile, model.url);
			await mkdir(path.join(project, ".pi"));
			await writeFile(path.join(project, ".pi/settings.json"), JSON.stringify({ defaultTools: ["read", "grep"], defaultModel: "not-a-host-model" }));
			for (const { flags, expected } of [
				{ flags: [], expected: ["grep", "read"] },
			]) {
				await runCli(profile, dir, ["--ssh", `fixture:${project}`, ...flags, "--no-mcp", "-p", "Check tools"]);
				expect(model.requests.at(-1)?.tools?.map(t => t.function.name).sort() ?? [], flags.join(" ")).toEqual(expected);
			}
		} finally { await model.close(); }
	}, 30000);

	it("目录名冲突的项目使用不同 SSH 别名，CLI 附件只读取指定远端文件", async () => {
		const { root, dir } = server;
		const profile = await mkdtemp(path.join(dir, "attachments-"));
		const model = await startModelServer(() => ({ text: "finished" }));
		try {
			await setupCli(profile, model.url);
			await writeFile(path.join(dir, "note.md"), "host-only marker");
			for (const [host, name] of [["fixture", "app-core"], ["fixture-other", "app/core"]] as const) {
				const repo = path.join(root, name);
				await mkdir(repo, { recursive: true });
				const note = path.join(root, `${host}.md`);
				await writeFile(note, `remote:${name}`);
				await symlink(note, path.join(repo, "note.md"));
				if (host === "fixture-other") {
					await expect(runCli(profile, dir, ["--ssh", `fixture:${repo}`, "-p", "Read the attachment"])).rejects.toThrow(/different SSH alias/u);
				}
				await runCli(profile, dir, ["--ssh", `${host}:${repo}`, "--no-tools", "-p", "Read the attachment", "--", "@note.md"]);
				const request = model.requests.at(-1);
				expect(request?.tools ?? []).toEqual([]);
				const user = request?.messages.findLast(m => m.role === "user");
				expect(JSON.stringify(user?.content)).toContain(`remote:${name}`);
				expect(JSON.stringify(user?.content)).toContain(`${repo}/note.md`);
				expect(JSON.stringify(user?.content)).not.toMatch(/host-only marker|opi-attachments-/u);
			}
			await writeFile(path.join(dir, "only-local.txt"), "not a remote attachment");
			await expect(runCli(profile, dir, ["--ssh", `fixture:${root}/app-core`, "-p", "@only-local.txt"])).rejects.toThrow(/only-local.txt/u);
			expect((await readdir(path.join(profile, "ssh-workspaces"))).sort()).toEqual(["fixture", "fixture-other"]);
			const repo = path.join(root, "app-core");
			await truncate(path.join(repo, "note.md"), 32 * 1024 * 1024 + 1);
			await expect(runCli(profile, dir, ["--ssh", `fixture:${repo}`, "-p", "@note.md"])).rejects.toThrow("exceeds 32 MiB");
			const state = await prepareRemoteSessionDir(profile, { protocol: "ssh", authority: "fixture", path: repo });
			const history = SessionManager.create(state, state);
			history.appendMessage({ role: "user", content: "Earlier turn", timestamp: Date.now() });
			history.appendMessage({ role: "bashExecution", command: "make", output: "retained tail", truncated: true, cancelled: false, exitCode: 0,
				fullOutputPath: "/host-only/sdk-output.log", timestamp: Date.now() });
			const file = history.getSessionFile();
			if (!file) throw new Error("Expected persisted Bash message");
			await runCli(profile, dir, ["--ssh", `fixture:${repo}`, "--session", file, "-p", "Check previous output"]);
			const request = JSON.stringify(model.requests.at(-1)?.messages);
			expect(request).toContain("retained tail");
			expect(request).not.toContain("/host-only/sdk-output.log");
		} finally { await model.close(); }
	}, 25000);
	it("子代理读取远端任务目录并将正文返回主会话", async () => {
		const { root, dir } = server;
		const profile = await mkdtemp(path.join(dir, "agent-"));
		const repo = await mkdtemp(path.join(root, "project-"));
		await mkdir(path.join(profile, "agents"));
		await mkdir(path.join(repo, "src"));
		const cwd = path.join(repo, "src");
		await writeFile(path.join(cwd, "where.txt"), "child remote marker");
		await writeFile(path.join(dir, "ssh-home-marker"), `ssh-home:${dir}:end\n`);
		await writeFile(path.join(profile, "agents", "probe.md"), `---\nname: probe\ndescription: Inspect workspace\ntools: bash\n---\nReport the file contents.`);
		const model = await startModelServer(request => {
			const message = JSON.stringify(request.messages.findLast(m => m.role === "user"));
			if (message?.includes("check child workspace")) return request.messages.at(-1)?.role === "tool"
				? { text: JSON.stringify(request.messages.at(-1)?.content) } : { tool: "bash", args: { command: "cat ~/ssh-home-marker where.txt" } };
			return request.messages.at(-1)?.role === "tool" ? { text: "finished" }
				: { tool: "subagent", args: { profile: "probe", task: "check child workspace", cwd: "src" } };
		});
		try {
			await setupCli(profile, model.url);
			await runCli(profile, dir, ["--ssh", `fixture:${repo}`, "--tools", "subagent,bash", "-p", "Delegate the task"]);
			expect(JSON.stringify(model.requests[0]?.messages)).toContain("probe: Inspect workspace");
			const result = JSON.stringify(model.requests.at(-1)?.messages.at(-1)?.content);
			expect(result).toContain("child remote marker");
			expect(result).toContain(`ssh-home:${dir}:end`);
		} finally { await model.close(); }
	}, 30000);
	it.each([
		{ mode: "显式路径", flags: ["--approve"] },
		{ mode: "省略路径", flags: ["--no-approve"] },
		{ mode: "恢复只读工具", flags: ["--approve"] },
		{ mode: "省略路径", flags: ["--tools", "read,grep"] },
		{ mode: "省略路径", flags: ["--no-mcp", "--no-skills", "--no-prompt-templates", "--approve"] },
		{ mode: "省略路径", flags: ["--no-skills", "--approve", "--skill", "./explicit-review.md"] },
	])("CLI $mode $flags 从远端目录续聊，按开关加载模板和技能", async ({ mode, flags }) => {
		const { dir, root } = server;
		const entry = path.resolve("dist/tui/opi");
		const host = "fixture";
		const cwd = mode === "显式路径" ? root : dir;
		let target = "fixture";
		if (mode === "显式路径") {
			const link = path.join(dir, "repo-link");
			await symlink(root, link);
			target = `${host}:${link}`;
		}
		const profile = await mkdtemp(path.join(dir, "profile-"));
		let profileEnv = profile;
		if (mode === "显式路径") {
			// 宿主配置可由相对符号链接定位；SDK 续聊和远端工具需认同同一工作区。
			const link = path.join(dir, "profile-link");
			await symlink(profile, link);
			profileEnv = path.relative(dir, link);
		}
		const sessionDir = await prepareRemoteSessionDir(profile, { protocol: "ssh", authority: host, path: cwd });
		const session = SessionManager.create(sessionDir, sessionDir);
		if (mode === "恢复只读工具") {
			const toolsAdded = ["read", "grep"].map(name => ({ name, description: name, parameters: { type: "object" as const, properties: {} } }));
			session.appendMessage({ role: "system", content: "", toolsAdded, timestamp: Date.now() });
		}
		session.appendMessage({ role: "user", content: "saved conversation", timestamp: Date.now() });
		const file = session.getSessionFile();
		if (!file) throw new Error("Expected a persisted session");
		const skills = path.join(profile, "skills", "review");
		await mkdir(skills, { recursive: true });
		await writeFile(path.join(skills, "SKILL.md"), "---\nname: review\ndescription: Review files\n---\nReview the changes.");
		if (flags.includes("--skill")) await writeFile(path.join(dir, "explicit-review.md"), "---\nname: review\ndescription: Explicit review\n---\nExplicit skill body.");
		for (const [base, name] of [[".agents", "review"], [".pi", "project-only"]] as const) {
			const skill = path.join(cwd, base, "skills", name);
			await mkdir(skill, { recursive: true });
			await writeFile(path.join(skill, "SKILL.md"), `---\nname: ${name}\ndescription: Remote ${name}\n---\nRemote skill body.`);
		}
		const prompts = path.join(cwd, ".pi/prompts");
		await mkdir(prompts, { recursive: true });
		await writeFile(path.join(prompts, "project-check.md"), "Check the project: $1");
		const resume = mode === "显式路径" ? ["--session", path.relative(dir, file)] : ["--continue"];
		const model = await startModelServer(() => ({ text: "done" }));
		try {
			await setupCli(profile, model.url);
			const discoverSkills = !flags.includes("--no-skills"), hasSkills = discoverSkills || flags.includes("--skill");
			const trustedSkills = flags.includes("--approve") && discoverSkills;
			const messages = [...hasSkills ? ["/skill:review"] : [], ...trustedSkills ? ["/skill:project-only"] : [], "/project-check fixture"];
			const cli = exec(entry, ["--ssh", target, "--offline", ...resume, ...flags, "-p", ...messages], {
				cwd: dir, env: { ...process.env, PI_CODING_AGENT_DIR: profileEnv }, timeout: 12000,
			});
			cli.child.stdin?.end();
			expect((await cli).stdout).toContain("done");
			const request = model.requests.at(-1);
			expect(JSON.stringify(request)).toContain("saved conversation");
			expect(JSON.stringify(request?.messages.at(-1)).includes("Check the project: fixture")).toBe(flags.includes("--approve") && !flags.includes("--no-prompt-templates"));
			const names = request?.tools?.map(t => t.function.name).filter(name => name !== "tool_search").sort();
			expect(names).toEqual(flags.includes("--tools") || mode === "恢复只读工具" ? ["grep", "read"] : sshDefaultTools);
			const saved = await readFile(file, "utf8");
			expect(saved.includes('"loadedBy":"manual"')).toBe(hasSkills);
			expect(saved.includes("Remote skill body.")).toBe(trustedSkills);
			if (flags.includes("--skill")) expect(saved).toContain("Explicit skill body.");
			if (trustedSkills) {
				expect(saved).toContain(`"remoteWorkspace":${JSON.stringify(`${host}:${cwd}`)}`);
				expect(saved).toContain(path.join(cwd, ".pi/skills/project-only/SKILL.md"));
			}
		} finally { await model.close(); }
	}, 15000);
});
