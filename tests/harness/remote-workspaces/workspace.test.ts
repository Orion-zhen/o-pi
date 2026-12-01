import { loadLspConfigResult } from "../../../src/harness/lsp/config/loader.ts";
import { fileConfig } from "../../helpers/file-config.ts";
import { access, appendFile, copyFile, mkdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createEventBus, createExtensionRuntime, SessionManager, type BuildSystemPromptOptions, type UserBashEventResult } from "@earendil-works/pi-coding-agent";
import { loadExtensionFromFactory } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";
import { normalizeBuildSystemPromptOptions } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startTestSshd } from "../../helpers/sshd.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { createProtocolServer, send } from "../lsp/transport/fixtures.ts";
import { withTimeout } from "../../../src/harness/lsp/protocol/timeout.ts";
import { pathToFileURL } from "node:url";
import { executeTool, textResult } from "../file-tools/extension-fixture.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerPromptPreparation } from "../../../src/harness/extensions/system-prompt.ts";
import { registerWorkspaceTools } from "../../../src/harness/extensions/workspace-tools.ts";
import { createRemoteSession } from "../../../src/harness/remote-workspaces/extensions/session.ts";
import { localSession } from "../../../src/harness/extensions/session.ts";
import { createSubagentExtension } from "../../../src/harness/extensions/subagent.ts";
import { readCurrentSystemPrompt } from "../../../src/harness/system-prompt/current.ts";
import { openRemoteWorkspace, type RemoteWorkspace } from "../../../src/harness/remote-workspaces/workspace.ts";
import { parseSshTarget } from "../../../src/harness/remote-workspaces/connections/ssh/address.ts";

function sessionTools(session: ReturnType<typeof createRemoteSession>) {
	return (pi: ExtensionAPI) => {
		registerWorkspaceTools(pi, session.bind(pi));
		registerPromptPreparation(pi, session.prompt);
	};
}

it("SSH 入口拒绝无效别名和含换行符的路径", () => {
	for (const input of ["", "dev@build", "[::1]", "-q:/tmp", ".:/tmp", "..:/tmp", "build:/tmp\nother"]) expect(() => parseSshTarget(input)).toThrow();
});

describe.runIf(process.env.OPI_TEST_SSHD === "1")("真实 SSH 工作区", () => {
	let dir: string, root: string, clientConfig: string, workspace: RemoteWorkspace;
	let shutdown: () => Promise<void>;
	beforeAll(async () => {
		({ dir, root, clientConfig, dispose: shutdown } = await startTestSshd());
		workspace = await openRemoteWorkspace(parseSshTarget(`fixture:${root}`));
	});
	afterAll(async () => {
		try { await workspace?.dispose(); }
		finally { await shutdown?.(); }
	});
	it("只恢复本工作区的会话，不为其他会话组装工作区提示词", async () => {
		const local = path.join(dir, "bound-state");
		const other = path.join(dir, "other-state");
		const createFile = (cwd: string) => {
			const manager = SessionManager.create(cwd, cwd);
			manager.appendMessage({ role: "user", content: "saved session", timestamp: Date.now() });
			const file = manager.getSessionFile();
			if (!file) throw new Error("Expected a persisted session");
			return file;
		};
		const ownSession = createFile(local), foreignSession = createFile(other);
		const session = createRemoteSession(workspace, local, { contextFiles: true, skills: "off" });
		const { handlers } = registerExtension(sessionTools(session), { registerFlag() {} });
		const ui = { notify: vi.fn() };
		const ctx = { cwd: local, ui, sessionManager: SessionManager.inMemory(local), isProjectTrusted: () => true };
		try {
			expect(await handlers.get("session_before_switch")?.({ reason: "resume", targetSessionFile: ownSession }, ctx)).toBeUndefined();
			expect(await handlers.get("session_before_switch")?.({ reason: "resume", targetSessionFile: foreignSession }, ctx)).toEqual({ cancel: true });
			expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("--fork"), "warning");
			const foreign = { ...ctx, cwd: other };
			const options = normalizeBuildSystemPromptOptions({ cwd: other, selectedTools: ["read"], sections: { cwd: other } });
			const original = structuredClone(options);
			await handlers.get("before_agent_start")?.({ systemPromptOptions: options }, foreign);
			expect(options).toEqual(original);
			const localOptions = normalizeBuildSystemPromptOptions({ cwd: local });
			const preview = structuredClone(localOptions);
			await session.prompt.prepare(preview, foreign);
			expect(preview).toEqual(localOptions);
		} finally { await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); }
	});
	it.each([["linux", "Linux"], ["darwin", "macOS"]] as const)("重复预览 %s 工作区提示词使用远端平台，保留原始上下文与个人技能索引", async (platform, os) => {
		const session = createRemoteSession({ ...workspace, platform }, dir, { contextFiles: false, skills: "explicit" });
		const filePath = path.join(dir, "preview", "SKILL.md");
		const base: BuildSystemPromptOptions = {
			cwd: dir, selectedTools: ["skill"], customPrompt: "custom preview",
			contextFiles: [{ path: path.join(dir, "AGENTS.md"), content: "host preview instruction" }],
			skills: [{ name: "preview", description: "preview skill", filePath, baseDir: path.dirname(filePath),
				sourceInfo: { path: filePath, source: "user", scope: "user", origin: "top-level" }, disableModelInvocation: false }],
		};
		const original = structuredClone(base);
		const ctx = { cwd: dir, sessionManager: SessionManager.inMemory(dir), isIdle: () => true,
			isProjectTrusted: () => false, getSystemPrompt: () => "", getSystemPromptOptions: () => base };
		const first = await readCurrentSystemPrompt(ctx, session.prompt);
		expect(first).toContain(`OS: ${os}\nWorkspace: ${root}`);
		expect(first).toContain("preview: preview skill");
		expect(first).not.toContain("host preview instruction");
		expect(await readCurrentSystemPrompt(ctx, session.prompt)).toBe(first);
		expect(base).toEqual(original);
	});
	it.each(["local", "ssh"] as const)("/run 在 %s 会话中按当前工作区和用户配置补全", async mode => {
		const local = path.join(dir, "completions-" + mode);
		const projectAgents = path.join(mode === "ssh" ? root : local, ".pi", "agents");
		await mkdir(local, { recursive: true });
		await mkdir(projectAgents, { recursive: true });
		await writeFile(path.join(projectAgents, "completion-scout.md"), "---\nname: completion-scout\ndescription: Scout\n---\nInspect.");
		const config = path.join(local, "subagent.jsonc");
		await writeFile(config, JSON.stringify({ allow_project_agents: true }));
		vi.stubEnv("PI_SUBAGENT_USER_CONFIG", config);
		try {
			const session = mode === "ssh" ? createRemoteSession(workspace, local, { contextFiles: false, skills: "off" }) : localSession();
			const extension = await loadExtensionFromFactory(createSubagentExtension(session), local, createEventBus(), createExtensionRuntime());
			const complete = extension.commands.get("run")?.getArgumentCompletions;
			if (!complete) throw new Error("Missing /run completions");
			const start = async (cwd: string) => {
				for (const handler of extension.handlers.get("session_start") ?? []) {
					await handler({ type: "session_start", reason: "resume" }, { cwd, isProjectTrusted: () => false });
				}
			};
			await start(local);
			expect(await complete("completion-")).toEqual([{ value: "completion-scout", label: "completion-scout - Scout" }]);
			await writeFile(config, '{"allow_project_agents":false}');
			expect(await complete("completion-")).toBeNull();
			await writeFile(config, '{"allow_project_agents":true}');
			await start(dir);
			expect(await complete("completion-")).toBeNull();
		} finally { vi.unstubAllEnvs(); }
	});
	it("子代理按工作区解析真实目录，拒绝工作区外的链接和普通文件", async () => {
		const child = path.join(root, "agent-child");
		await mkdir(child);
		await symlink(child, path.join(root, "agent-alias"));
		await symlink(dir, path.join(root, "agent-escape"));
		await writeFile(path.join(root, "agent-file"), "not a directory");
		await expect(workspace.resolveAgentCwd("agent-alias")).resolves.toBe(child);
		await expect(workspace.resolveAgentCwd("agent-escape")).rejects.toThrow("cwd escapes workspace");
		await expect(workspace.resolveAgentCwd("agent-file")).rejects.toThrow("Not a workspace directory");
	});
	it("远端 MCP 局部配置报错，不改变同名宿主服务，只有宿主全局配置可写", async () => {
		const local = path.join(dir, "mcp-settings");
		const project = path.join(root, ".pi/mcp.json");
		await mkdir(local);
		await mkdir(path.dirname(project), { recursive: true });
		const global = path.join(local, "mcp.json");
		await writeFile(global, JSON.stringify({ mcpServers: { "host-only": { command: "host" }, shared: { command: "shared", exposure: "direct" } } }));
		const content = JSON.stringify({ mcpServers: { remote: { command: "remote" }, host_only: { command: "collision" }, shared: { enabled: false, exposure: "hidden" } } });
		await writeFile(project, content);
		vi.stubEnv("PI_CODING_AGENT_DIR", local);
		try {
			const mcp = workspace.mcp(() => true);
			const catalog = await mcp.loadConfig({ cwd: local, isProjectTrusted: () => true });
			expect(catalog.projectConfig).toBeUndefined();
			const entries = new Map(catalog.servers.map(entry => [entry.name, entry]));
			expect(catalog.errors).toEqual(expect.arrayContaining([expect.stringContaining('server "shared" needs "command" or "url"'), expect.stringContaining('"host_only" conflicts with "host-only"')]));
			expect(entries.has("host_only")).toBe(false);
			const remote = entries.get("remote"), shared = entries.get("shared");
			if (!remote || !shared) throw new Error("Missing MCP server");
			expect(shared).toMatchObject({ scope: "global", source: global, config: { command: "shared", exposure: "direct" } });
			expect(shared.config.enabled).not.toBe(false);
			expect(() => mcp.updateConfig(remote, { enabled: false })).toThrow(/只读/);
			mcp.updateConfig(shared, { enabled: false });
			expect(JSON.parse(await readFile(global, "utf8")).mcpServers.shared).toEqual({ command: "shared", exposure: "direct", enabled: false });
			expect(await readFile(project, "utf8")).toBe(content);
		} finally { vi.unstubAllEnvs(); await rm(project); }
	});
	it("~ 打开远端主目录", async () => {
		const ws = await openRemoteWorkspace(parseSshTarget("fixture:~"));
		try { expect(ws).toMatchObject({ platform: process.platform, root: dir }); } finally { await ws.dispose(); }
	});
	it("工作区按别名登录，由远端解析符号链接之后的父目录", async () => {
		await mkdir(path.join(root, "release", "current"), { recursive: true });
		const link = path.join(root, "active");
		await symlink("release/current", link);
		const ws = await openRemoteWorkspace(parseSshTarget(`fixture:${path.relative(dir, link)}/..`));
		try { expect(ws.root).toBe(path.join(root, "release")); } finally { await ws.dispose(); }
	});
	it("取消连接时终止握手并返回取消原因", async () => {
		const controller = new AbortController();
		const opening = openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: root }, controller.signal);
		controller.abort(new Error("取消打开 SSH 工作区"));
		await expect(opening).rejects.toBe(controller.signal.reason);
	});
	it("远端只需预装 worker 和 Bash，缺少 worker 不回退或上传", async () => {
		const server = await startTestSshd({ restrictPath: true });
		const bin = path.join(server.dir, "bin");
		const open = () => openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: server.root });
		try {
			await expect(open()).rejects.toThrow("requires Bash in PATH");
			await symlink("/bin/bash", path.join(bin, "bash"));
			const ws = await open();
			try {
				expect(await ws.executable("bash")).toBe(path.join(bin, "bash"));
				expect(await ws.executable("git")).toBeNull();
				const files = ws.fileTools(() => loadLspConfigResult(ws.configProject));
				try {
					const result = await files.execute(["write", { path: "minimal.txt", content: "remote" }], {
						sessionId: "minimal", config: await fileConfig(), pathAccess: { mounts: [], managedSchemes: [] },
					});
					expect(result).toMatchObject({ status: "written" });
					expect(await readFile(path.join(ws.root, "minimal.txt"), "utf8")).toBe("remote");
				} finally { await files.dispose(); }
				const output: Buffer[] = [];
				expect(await ws.shell.execBash('! command -v python3 && printf %s "$BASH"', chunk => output.push(chunk))).toEqual({ exitCode: 0 });
				expect(Buffer.concat(output).toString()).toBe(path.join(bin, "bash"));
			} finally { await ws.dispose(); }
			await rm(path.join(bin, "opi-remote-worker"));
			await expect(open()).rejects.toThrow(/opi-remote-worker/);
		} finally { await server.dispose(); }
	});
	it("worker 不解包资源目录也能解析 TypeScript 和渲染 PDF", async () => {
		await writeFile(path.join(root, "syntax.ts"), "export function greeting() { return 'hello'; }\n");
		await copyFile(new URL("../file-tools/fixtures/read/two-page.pdf", import.meta.url), path.join(root, "two-page.pdf"));
		const files = workspace.fileTools(() => loadLspConfigResult(workspace.configProject));
		try {
			const options = { sessionId: "assets", config: await fileConfig(), pathAccess: { mounts: [], managedSchemes: [] } };
			expect(await files.execute(["grep", { path: ["syntax.ts"], mode: "regex", query: "greet.ng" }], options))
				.toMatchObject({ regions: [{ kind: "function", symbol: "greeting" }] });
			expect(await files.execute(["read", { path: "two-page.pdf", pages: "1" }], options))
				.toMatchObject({ total_pages: 2, pages: [{ image: { mime_type: "image/png", data: expect.stringMatching(/^iVBORw0KGgo/) } }] });
			await expect(access(path.join(dir, ".pi/cache/opi"))).rejects.toMatchObject({ code: "ENOENT" });
		} finally { await files.dispose(); }
	});
	it("跨多帧读取二进制文件，Bash 的标准输出和错误输出保持顺序", async () => {
		const bytes = Buffer.alloc(600000);
		for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
		const file = `${root}/bulk.bin`;
		await writeFile(file, bytes);
		const chunks: Buffer[] = [];
		const result = await workspace.shell.execBash("printf A >&2; cat bulk.bin; printf Z >&2; exit 255", b => chunks.push(b));
		expect(result.exitCode).toBe(255);
		expect(Buffer.concat(chunks).equals(Buffer.concat([Buffer.from("A"), bytes, Buffer.from("Z")]))).toBe(true);
	});
	it("宿主临时目录不可写时模型 Bash 仍返回远端日志和有界预览", async () => {
		const unavailable = path.join(dir, "not-a-temp-directory");
		await writeFile(unavailable, "");
		await appendFile(clientConfig, "Host fixture-log\n SetEnv TMPDIR=.\n");
		const ws = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture-log", path: root });
		const session = createRemoteSession(ws, dir, { contextFiles: false, skills: "off" });
		const { registered, handlers } = registerExtension(sessionTools(session), { registerFlag() {} });
		const ctx = { cwd: dir, sessionManager: SessionManager.inMemory(dir), isProjectTrusted: () => false };
		vi.stubEnv("TMPDIR", unavailable);
		let logPath: string | undefined;
		try {
			const updates: string[] = [];
			const result = await executeTool(registered, "bash", { command: "node -e 'process.stdout.write(\"x\".repeat(2100000))'" }, ctx,
				undefined, event => updates.push(textResult(event)));
			const details = result.details;
			if (!details || typeof details !== "object" || !("full_output_path" in details) || typeof details.full_output_path !== "string") throw new Error("Missing remote log");
			logPath = details.full_output_path;
			expect(details).toMatchObject({ total_bytes: 2100000, capture_complete: true, output_state: "truncated" });
			expect(path.isAbsolute(logPath)).toBe(true);
			expect(ws.temporaryDirectory).toBe(".");
			expect(path.dirname(logPath)).toBe(await ws.native.realpath("."));
			const logStat = await stat(logPath);
			expect(logStat.size).toBe(2100000);
			expect(logStat.mode & 0o7777).toBe(0o600);
			expect(result.structuredContent).toMatchObject({ truncated: true });
			expect(updates.length).toBeGreaterThan(0);
			expect(Math.max(...updates.map(update => Buffer.byteLength(update)))).toBeLessThan(9000);
		} finally {
			vi.unstubAllEnvs();
			if (logPath) await rm(logPath);
			await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
			await ws.dispose();
		}
	});
	it.each(["aborted", "timed_out"] as const)("模型 Bash %s 后保留此前输出并停止后台写入", async status => {
		const session = createRemoteSession(workspace, dir, { contextFiles: false, skills: "off" });
		const { registered, handlers } = registerExtension(sessionTools(session), { registerFlag() {} });
		const ctx = { cwd: dir, sessionManager: SessionManager.inMemory(dir), isProjectTrusted: () => false };
		const stop = new AbortController();
		let log: string | undefined;
		try {
			const marker = `overdue-${status}`;
			const result = await executeTool(registered, "bash", { command: `(sleep 1; touch ${marker}) & echo ready; wait`, timeout: status === "timed_out" ? 0.4 : 5 }, ctx,
				stop.signal, event => { if (status === "aborted" && textResult(event).includes("ready")) stop.abort(); });
			const details = result.details;
			if (!details || typeof details !== "object" || !("full_output_path" in details) || typeof details.full_output_path !== "string") throw new Error("Missing remote log");
			log = details.full_output_path;
			expect(details).toMatchObject({ status, total_bytes: 6, capture_complete: true });
			expect(await readFile(log, "utf8")).toBe("ready\n");
			await new Promise(resolve => setTimeout(resolve, 1000));
			await expect(readFile(path.join(root, marker))).rejects.toMatchObject({ code: "ENOENT" });
		} finally {
			if (log) await rm(log);
			await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
		}
	});
	it("模型 Bash 已退出时不等待安静的后台任务", async () => {
		const session = createRemoteSession(workspace, dir, { contextFiles: false, skills: "off" });
		const { registered, handlers } = registerExtension(sessionTools(session), { registerFlag() {} });
		const ctx = { cwd: dir, sessionManager: SessionManager.inMemory(dir), isProjectTrusted: () => false };
		try {
			const result = await executeTool(registered, "bash", { command: "sleep 3 & echo ready", timeout: 1 }, ctx);
			expect(result.structuredContent).toMatchObject({ status: "exited", exit_code: 0, output: "ready\n" });
		} finally { await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); }
	});
	it("Bash 解析命令失败时保留诊断和退出状态", async () => {
		let diagnostic = "";
		const result = await workspace.shell.execBash("if (", b => { diagnostic += b; });
		expect(result.exitCode).toBe(2);
		expect(diagnostic.trim()).not.toBe("");
	});
	it("原工具完成远端 read → edit → bash，同名本机文件不变", async () => {
		const local = path.join(dir, "host-workspace");
		await mkdir(local);
		const name = "same.txt";
		await writeFile(path.join(local, name), "local sentinel");
		await writeFile(path.join(root, name), "remote sentinel");
		const { registered, handlers } = registerExtension(sessionTools(createRemoteSession(workspace, local, { contextFiles: true, skills: "discover" })), { registerFlag() {} });
		vi.stubEnv("PI_CODING_AGENT_DIR", local);
		const ctx = { cwd: local, isProjectTrusted: () => true, sessionManager: { getSessionId: () => "ssh-test", getSessionFile: () => undefined,
			getBranch: () => [], getEntry: () => undefined, getLeafId: () => null } };
		const tool = async (name: string, args: unknown) => textResult(await executeTool(registered, name, args, ctx));
		try {
			await writeFile(path.join(dir, "CLAUDE.MD"), "parent project instruction");
			await writeFile(path.join(root, "AGENTS.md"), "shadowed project instruction");
			await writeFile(path.join(root, "instructions.md"), "跨帧指令\n".repeat(8192) + "remote project instruction");
			await symlink("instructions.md", path.join(root, "AGENTS.override.md"));
			const configs = path.join(root, ".pi", "configs");
			await mkdir(configs, { recursive: true });
			await writeFile(path.join(configs, "file-tools.jsonc"), JSON.stringify({ blocked_path: ["private.txt"], ignored_path: ["hidden.txt"] }));
			await writeFile(path.join(root, "private.txt"), "private marker");
			await writeFile(path.join(root, "hidden.txt"), "hidden marker");
			await writeFile(path.join(local, "AGENTS.md"), "personal instruction");
			const options = normalizeBuildSystemPromptOptions({ cwd: local, sections: { cwd: "", project_context: "" }, selectedTools: ["read", "bash"] });
			const untrusted = structuredClone(options);
			await handlers.get("before_agent_start")?.({ systemPromptOptions: untrusted }, { ...ctx, isProjectTrusted: () => false });
			expect(untrusted.sections.project_context).toContain("personal instruction");
			expect(untrusted.sections.project_context).toContain("remote project instruction");
			await handlers.get("before_agent_start")?.({ systemPromptOptions: options }, { ...ctx, isProjectTrusted: () => true });
			expect(registered.find(tool => tool.name === "bash")).toMatchObject({ defaultActive: true });
			expect(registered.some(tool => tool.name === "powershell")).toBe(false);
			expect(options.sections.cwd).toContain(`OS: ${process.platform === "darwin" ? "macOS" : "Linux"}\nWorkspace: ${root}`);
			expect(options.sections.project_context).toMatch(/parent project instruction[\s\S]*remote project instruction/u);
			expect(options.sections.project_context).not.toContain("shadowed project instruction");
			expect(options.sections.project_context).toMatch(/personal instruction[\s\S]*remote project instruction/u);
			expect(await tool("ls", {})).toContain(name);
			expect((await executeTool(registered, "read", { path: "private.txt" }, ctx)).details).toMatchObject({ error: { code: "PROTECTED_PATH" } });
			expect((await executeTool(registered, "find", { query: "hidden.txt" }, ctx)).details).toMatchObject({ total_matches: 0 });
			const untrustedContext = { ...ctx, isProjectTrusted: () => false };
			expect((await executeTool(registered, "read", { path: "private.txt" }, untrustedContext)).details).toMatchObject({ error: { code: "PROTECTED_PATH" } });
			expect(await tool("find", { query: name })).toContain(name);
			expect(await tool("grep", { query: "remote sentinel", path: [name] })).toContain(name);
			expect(await tool("read", { path: name })).toContain("remote sentinel");
			await writeFile(path.join(root, name), "remote sentinel updated elsewhere");
			expect(await tool("edit", { path: name, edits: [{ old: "remote", new: "edited" }] })).toContain("<error>");
			await tool("read", { path: name });
			await tool("edit", { path: name, edits: [{ old: "remote", new: "edited" }] });
			expect(await tool("bash", { command: "cat same.txt" })).toContain("edited sentinel updated elsewhere");
			const logged = await executeTool(registered, "bash", { command: "echo retained; exit 1" }, ctx);
			const log: unknown = logged.details && typeof logged.details === "object" && "full_output_path" in logged.details ? logged.details.full_output_path : undefined;
			if (typeof log !== "string" || path.dirname(log) !== workspace.temporaryDirectory || !/^opi-output-[a-zA-Z0-9]+$/u.test(path.basename(log))) throw new Error("Missing remote output log");
			try { expect(await tool("read", { path: log })).toContain("retained"); } finally { await rm(log); }
			await tool("write", { path: "new.txt", content: "created" });
			expect(await readFile(path.join(root, "new.txt"), "utf8")).toBe("created");
			expect(await readFile(path.join(local, name), "utf8")).toBe("local sentinel");
			await writeFile(path.join(configs, "file-tools.jsonc"), "invalid JSONC");
			expect((await executeTool(registered, "read", { path: name }, ctx)).details).toMatchObject({ error: { code: "CONFIG_ERROR" } });
			await rm(path.join(configs, "file-tools.jsonc"));
			const broken = normalizeBuildSystemPromptOptions({ cwd: local, sections: { cwd: "" }, contextFiles: [{ path: "AGENTS.md", content: "host context" }] });
			await writeFile(path.join(root, "instructions.md"), Buffer.alloc(1024 * 1024 + 1));
			await expect(handlers.get("before_agent_start")?.({ systemPromptOptions: broken }, ctx)).rejects.toThrow("exceeds");
			expect(broken.cwd).toBe(root);
			expect(broken.contextFiles).toEqual([]);
			expect(broken.sections.cwd).toContain(`Workspace: ${root}`);
		} finally { vi.unstubAllEnvs(); await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); }
	}, 30000);
	it("在同一 SSH 连接上重载工具后，可以继续编辑已读取的文件", async () => {
		const manager = SessionManager.inMemory(dir);
		const session = createRemoteSession(workspace, dir, { contextFiles: false, skills: "off" });
		const ctx = { cwd: dir, sessionManager: manager, isProjectTrusted: () => false, ui: { setStatus() {} } };
		const bind = () => registerExtension(sessionTools(session), { registerFlag() {}, appendEntry: manager.appendCustomEntry.bind(manager) });
		const name = "reload-observation.txt";
		await writeFile(path.join(root, name), "before reload");
		const before = bind();
		try {
			expect(textResult(await executeTool(before.registered, "read", { path: name }, ctx))).toContain("before reload");
		} finally { await before.handlers.get("session_shutdown")?.({ reason: "reload" }, ctx); }
		const after = bind();
		try {
			await after.handlers.get("session_start")?.({ reason: "reload" }, ctx);
			const result = await executeTool(after.registered, "edit", { path: name, edits: [{ old: "before", new: "after" }] }, ctx);
			expect(result.details).toMatchObject({ status: "applied" });
			expect(await readFile(path.join(root, name), "utf8")).toBe("after reload");
		} finally { await after.handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); }
	});
	it("未授予项目信任时仍可写入，修复宿主 LSP 配置并重载后取得远端诊断", async () => {
		const config = path.join(dir, "lsp.jsonc"), marker = path.join(root, "server-info");
		await writeFile(config, "{broken");
		vi.stubEnv("PI_LSP_CONFIG", config);
		const ctx = { cwd: dir, isProjectTrusted: () => false, sessionManager: SessionManager.inMemory(dir) };
		const { registered, handlers, commands } = registerExtension(sessionTools(createRemoteSession(workspace, dir, { contextFiles: false, skills: "off" })), { registerFlag() {} });
		try {
			const commandCtx = { ...ctx, ui: { notify: vi.fn() } };
			const lsp = commands.get("lsp");
			if (!lsp) throw new Error("Missing /lsp command");
			await lsp("status", commandCtx);
			expect(commandCtx.ui.notify).toHaveBeenCalledWith(expect.stringContaining(
				`LSP disabled\nconfig: ${config}\nlast error: lsp user config is not valid JSONC.`), "info");
			const plain = await executeTool(registered, "write", { path: "without-lsp.ts", content: "export {}" }, ctx);
			expect(plain.details).toMatchObject({ status: "written" });
			expect(await readFile(path.join(root, "without-lsp.ts"), "utf8")).toBe("export {}");

			await writeFile(config, JSON.stringify({ servers: { fixture: { command: [process.execPath,
				path.resolve("tests/harness/lsp/fixtures/stdio-server.mjs"), "ssh", marker], languages: { typescript: "*.ts" } } } }));
			await lsp("reload", commandCtx);
			const progress = vi.fn();
			const result = await executeTool(registered, "write", { path: "remote.ts", content: "const x = 1;" }, ctx, undefined, progress);
			expect(progress).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ status: "writing" }) }));
			expect(JSON.stringify(result.details)).toContain("remote diagnostic");
			expect(JSON.parse(await readFile(marker, "utf8"))).toMatchObject({ root, home: dir, parent: null });
			await lsp("diagnostics ./remote.ts", commandCtx);
			expect(commandCtx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("remote diagnostic"), "error");
			await writeFile(config, JSON.stringify({ exclude_paths: [`~/${path.basename(root)}`] }));
			await lsp("reload", commandCtx);
			await lsp("status", commandCtx);
			expect(commandCtx.ui.notify).toHaveBeenLastCalledWith(expect.stringContaining("LSP disabled"), "info");
		} finally { vi.unstubAllEnvs(); await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); }
	}, 15000);
	it("通过远端 TCP 语言服务器诊断文件，服务停止后仍能写入", async () => {
		const server = await createProtocolServer({ fakeServers: [] }, { capabilities: { diagnosticProvider: {} }, routes: {
			"textDocument/diagnostic": (m, s) => send(s, { id: m.id, result: { kind: "full", items: [{ severity: 1, message: "TCP diagnostic",
				range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] } }),
		} });
		const config = path.join(dir, "tcp-lsp.jsonc");
		await writeFile(config, JSON.stringify({ servers: { fixture: { tcp: { host: "127.0.0.1", port: server.port }, languages: { typescript: "*.ts" } } } }));
		vi.stubEnv("PI_LSP_CONFIG", config);
		const ctx = { cwd: dir, isProjectTrusted: () => true, sessionManager: SessionManager.inMemory(dir) };
		const { registered, handlers } = registerExtension(sessionTools(createRemoteSession(workspace, dir, { contextFiles: false, skills: "off" })), { registerFlag() {} });
		try {
			const write = (name: string) => executeTool(registered, "write", { path: name, content: "const x = 1;" }, ctx);
			expect(JSON.stringify((await write("tcp.ts")).details)).toContain("TCP diagnostic");
			expect(server.messages.find(m => m.method === "initialize")?.params).toMatchObject({ rootUri: pathToFileURL(root).href, processId: null });
			await server.close();
			expect((await write("after-tcp.ts")).details).toMatchObject({ status: "written" });
			expect(await readFile(path.join(root, "after-tcp.ts"), "utf8")).toBe("const x = 1;");
		} finally { vi.unstubAllEnvs(); await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); await server.close(); }
	}, 15000);
	it("断开工作区终止未完成初始化的语言服务器，不等待脱离进程组的后代", async () => {
		const marker = path.join(root, "pending-lsp-pid"), release = path.join(root, "release-lsp-worker");
		const child = 'setInterval(() => { if (require("node:fs").existsSync(process.argv[1])) process.exit(); }, 20); setTimeout(() => process.exit(), 8000)';
		const script = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}, process.argv[2]], { detached: true, stdio: "inherit" }); require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);`;
		const config = path.join(dir, "pending-lsp.jsonc");
		await writeFile(config, JSON.stringify({ servers: { fixture: { command: [process.execPath, "-e", script, marker, release], languages: { typescript: "*.ts" } } } }));
		vi.stubEnv("PI_LSP_CONFIG", config);
		const ws = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: root });
		const { registered, handlers } = registerExtension(sessionTools(createRemoteSession(ws, dir, { contextFiles: false, skills: "off" })), { registerFlag() {} });
		const ctx = { cwd: dir, isProjectTrusted: () => false, sessionManager: SessionManager.inMemory(dir) };
		try {
			const pending = expect(executeTool(registered, "write", { path: "pending.ts", content: "export {}" }, ctx)).rejects.toThrow("outcome unknown");
			const pid = await vi.waitFor(async () => Number(await readFile(marker, "utf8")), { timeout: 5000 });
			await withTimeout(ws.dispose(), 1500);
			await pending;
			await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 1500 });
		} finally {
			await writeFile(release, ""); await ws.dispose();
			await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); vi.unstubAllEnvs();
		}
	}, 10000);
	it("分支加载的本机技能可以读写，断线也不把普通路径改为本机路径", async () => {
		const local = path.join(dir, "skill-state"), skill = path.join(dir, "review"), file = path.join(skill, "SKILL.md");
		await mkdir(local); await mkdir(skill);
		const hostConfig = path.join(local, ".pi", "configs");
		await mkdir(hostConfig, { recursive: true });
		await writeFile(path.join(hostConfig, "file-tools.jsonc"), "invalid host project config");
		await writeFile(file, "---\nname: review\ndescription: Review project files\n---\nUse checklist.txt");
		await writeFile(path.join(local, "private"), "outside the skill");
		await symlink(local, path.join(skill, "escape"));
		const connection = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: root });
		const manager = SessionManager.inMemory(local);
		const ctx = { cwd: local, isProjectTrusted: () => true, sessionManager: manager };
		const { registered, handlers } = registerExtension(sessionTools(createRemoteSession(connection, local, { contextFiles: true, skills: "explicit" })), {
			registerFlag() {}, appendEntry: manager.appendCustomEntry.bind(manager), sendMessage() {},
			getCommands: () => [{ name: "skill:review", source: "skill", sourceInfo: { path: file, scope: "user" } }],
		});
		const tool = async (name: string, args: unknown) => textResult(await executeTool(registered, name, args, ctx));
		const resource = "skill://review/checklist.txt";
		try {
			expect(await tool("write", { path: resource, content: "unauthorized" })).toContain("not authorized");
			expect(await handlers.get("input")?.({ text: "/skill:review" }, ctx)).toEqual({ action: "handled" });
			await connection.dispose();
			await tool("write", { path: resource, content: "before" });
			expect(await tool("read", { path: resource })).toContain("before");
			await tool("edit", { path: resource, edits: [{ old: "before", new: "after" }] });
			expect(await readFile(path.join(skill, "checklist.txt"), "utf8")).toBe("after");
			expect(await tool("find", { query: "checklist", path: ["skill://review"] })).toContain("checklist.txt");
			expect(await tool("grep", { query: "after", path: [resource] })).toContain("checklist.txt");
			expect(await tool("grep", { query: "outside", path: [resource, local] })).toContain("separate calls");
			expect(await tool("write", { path: "skill://review/escape/private", content: "changed" })).toContain("escapes its authorized root");
			expect(await readFile(path.join(local, "private"), "utf8")).toBe("outside the skill");
			await expect(tool("read", { path: file })).rejects.toThrow("SSH connection closed");
			expect(await tool("bash", { command: `cat ${resource}` })).toContain("another filesystem");
			manager.resetLeaf();
			expect(await tool("read", { path: resource })).toContain("not authorized");
		} finally { await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); await connection.dispose(); }
	});
	it("从仓库子目录发现项目技能，按分支来源读写且不回退到本机", async () => {
		const repo = path.join(dir, "skills-repo"), cwd = path.join(repo, "src");
		const project = path.join(repo, ".agents/skills/review"), local = path.join(dir, "user-review");
		for (const directory of [cwd, path.join(repo, ".git"), project, local]) await mkdir(directory, { recursive: true });
		for (const [directory, note] of [[local, "host"], [project, "project"]] as const) {
			await writeFile(path.join(directory, "SKILL.md"), `---\nname: review\ndescription: ${note}\n---\n${note}`);
			await writeFile(path.join(directory, "note"), note);
		}
		const connection = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: cwd });
		const sessionManager = SessionManager.inMemory(dir);
		let trusted = false;
		const select = vi.fn(async () => "Allow for session");
		const ctx = { cwd: dir, sessionManager, isProjectTrusted: () => trusted, hasUI: true, ui: { notify() {}, select } };
		const config = path.join(dir, "skill-approval.jsonc");
		await writeFile(config, JSON.stringify({ tools: { write: { default_action: "ask" } } }));
		const session = createRemoteSession(connection, dir, { contextFiles: false, skills: "discover" });
		const { handlers, registered } = registerExtension(sessionTools(session), {
			registerFlag() {}, getCommands: () => [{ name: "skill:review", source: "skill", sourceInfo: { path: path.join(local, "SKILL.md"), scope: "user" } }],
			getAllTools: () => [{ name: "write", sourceInfo: { path: "<inline:tools-runtime>" } }],
			appendEntry: sessionManager.appendCustomEntry.bind(sessionManager), sendMessage() {},
		});
		const load = () => handlers.get("input")?.({ text: "/skill:review" }, ctx);
		const file = "skill://review/note";
		const tool = async (name: string, args: unknown) => textResult(await executeTool(registered, name, args, ctx));
		async function writeNote(content: string) {
			const input = { path: "skill://review/approved.txt", content };
			const event = { type: "tool_call", toolName: "write", toolCallId: "write-1", input };
			await handlers.get("tool_execution_start")?.(event, ctx);
			try {
				expect(await handlers.get("tool_call")?.(event, ctx)).toBeUndefined();
				const result = await executeTool(registered, "write", input, ctx);
				expect(result.details).toMatchObject({ status: "written" });
				await handlers.get("tool_result")?.({ ...event, ...result }, ctx);
			} finally { await handlers.get("tool_execution_end")?.(event, ctx); }
		}
		vi.stubEnv("PI_APPROVAL_GATE_CONFIG", config);
		try {
			await handlers.get("resources_discover")?.({}, ctx);
			await load();
			await writeNote("local");
			await writeNote("still local");
			expect(select).toHaveBeenCalledTimes(1);
			expect(await tool("read", { path: file })).toContain("host");
			const userLeaf = sessionManager.getLeafId();
			if (!userLeaf) throw new Error("Missing skill disclosure");
			trusted = true;
			await handlers.get("resources_discover")?.({}, ctx);
			expect(await tool("read", { path: file })).toContain("host");
			const pending = { path: "skill://review/approved.txt", content: "old approval" };
			expect(await handlers.get("tool_call")?.({ type: "tool_call", toolName: "write", toolCallId: "write-1", input: pending }, ctx)).toBeUndefined();
			await load();
			expect(await tool("write", pending)).toContain("mount changed after approval");
			expect(await tool("read", { path: file })).toContain("project");
			await writeNote("remote");
			expect(select).toHaveBeenCalledTimes(2);
			expect(await readFile(path.join(local, "approved.txt"), "utf8")).toBe("still local");
			expect(await readFile(path.join(project, "approved.txt"), "utf8")).toBe("remote");
			await tool("edit", { path: file, edits: [{ old: "project", new: "edited" }] });
			await tool("write", { path: "skill://review/new", content: "new" });
			expect(await readFile(path.join(project, "note"), "utf8")).toBe("edited");
			expect(await readFile(path.join(project, "new"), "utf8")).toBe("new");
			trusted = false;
			expect(await tool("read", { path: file })).toContain("not authorized");
			trusted = true;
			await connection.dispose();
			await expect(tool("read", { path: file })).rejects.toThrow("SSH connection closed");
			await expect(tool("bash", { command: `cat ${file}` })).rejects.toThrow("SSH connection closed");
			sessionManager.branch(userLeaf);
			expect(await tool("read", { path: file })).toContain("host");
			expect(await tool("bash", { command: `cat ${file}` })).toContain("another filesystem");
		} finally { vi.unstubAllEnvs(); await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); await connection.dispose(); }
	}, 15000);
	it("Bash 使用远端环境审批，环境变化后不执行未经审批的写入", async () => {
		const rules = path.join(dir, "environment-rules.jsonc");
		const base = await readFile(clientConfig, "utf8");
		const configure = (out: string, hook = "") => writeFile(clientConfig, `${base}Host fixture-env\n SendEnv LANG\n SetEnv "OPI_TEST_POLICY_ROOT=${root}" OPI_TEST_OUT=${out} ${hook}\n`);
		await configure("allowed");
		await writeFile(rules, JSON.stringify({ tools: { shell: { facts: { protected: { action: "deny", path_globs: ["$OPI_TEST_POLICY_ROOT/protected"], reason: "protected output" } } } } }));
		vi.stubEnv("PI_APPROVAL_GATE_CONFIG", rules);
		vi.stubEnv("OPI_TEST_OUT", "protected");
		vi.stubEnv("LANG", "C");
		const ctx = { cwd: dir, sessionManager: SessionManager.inMemory(dir), hasUI: false, isProjectTrusted: () => false };
		async function open() {
			const ws = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture-env", path: root });
			const session = createRemoteSession(ws, dir, { contextFiles: false, skills: "off" });
			const { handlers, registered } = registerExtension(sessionTools(session), { registerFlag() {},
				getAllTools: () => [{ name: "bash", sourceInfo: { path: "<inline:tools-runtime>" } }], appendEntry() {},
			});
			return { ws, approve: (input: {command: string}) => handlers.get("tool_call")?.({ type: "tool_call", toolName: "bash", input, toolCallId: "bash-env" }, ctx),
				run: (input: {command: string}) => executeTool(registered, "bash", input, ctx) };
		}
		try {
			const first = await open();
			const input = { command: 'printf %s "$LANG" >"$OPI_TEST_OUT"' };
			const branch = { command: 'case "$OPI_TEST_OUT" in allowed) echo ok;; *) echo >protected;; esac' };
			try {
				expect(await first.approve({ command: "cat README.md" })).toBeUndefined();
				expect(await first.approve({ command: "git push" })).toMatchObject({ block: true });
				expect(await first.approve(branch)).toBeUndefined();
				expect(await first.approve(input)).toBeUndefined();
				vi.stubEnv("LANG", "POSIX");
				await configure("protected");
				expect((await first.run(input)).details).toMatchObject({ exit_code: 0 });
				expect(await readFile(path.join(root, "allowed"), "utf8")).toBe("C");
				await expect(readFile(path.join(root, "protected"))).rejects.toMatchObject({ code: "ENOENT" });
			} finally { await first.ws.dispose(); }
			const second = await open();
			try {
				for (const call of [branch, input]) expect(await second.approve(call)).toMatchObject({ block: true, reason: expect.stringContaining("protected output") });
			} finally { await second.ws.dispose(); }
			await configure("allowed", "BASH_ENV=/dev/null");
			const hooked = await open();
			try { expect(await hooked.approve({ command: "cat README.md" })).toMatchObject({ block: true }); }
			finally { await hooked.ws.dispose(); }
		} finally { vi.unstubAllEnvs(); }
	}, 15000);
	it("模型 Bash 过滤 SSH 环境，审批后沿用选定的 Python 环境，手动 Bash 保留登录环境", async () => {
		const shellConfig = path.join(dir, "model-shell.jsonc");
		await appendFile(clientConfig, "Host fixture-model\n SetEnv OPI_TEST_TOKEN=fixture OPI_TEST_PROJECT=remote\n");
		const workdir = path.join(root, "model-environment"), venv = path.join(workdir, ".venv");
		await mkdir(path.join(venv, "bin"), { recursive: true });
		await writeFile(path.join(venv, "pyvenv.cfg"), "");
		await symlink(process.execPath, path.join(venv, "bin/python"));
		await writeFile(shellConfig, "{}");
		vi.stubEnv("PI_SHELL_TOOLS_CONFIG", shellConfig);
		const ws = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture-model", path: workdir });
		const session = createRemoteSession(ws, dir, { contextFiles: false, skills: "off" });
		const { handlers, registered } = registerExtension(sessionTools(session), { registerFlag() {}, appendEntry() {},
			getAllTools: () => [{ name: "bash", sourceInfo: { path: "<inline:tools-runtime>" } }],
		});
		const sessionManager = SessionManager.inMemory(dir);
		const ctx = { cwd: dir, sessionManager, hasUI: false, isProjectTrusted: () => false };
		const tool = (input: { command: string }) => executeTool(registered, "bash", input, ctx);
		try {
			const input = { command: 'printf "seen:%s|%s|%s|%s" "$OPI_TEST_TOKEN" "$OPI_TEST_PROJECT" "$VIRTUAL_ENV" "$PI_SESSION_ID"' };
			expect(await handlers.get("tool_call")?.({ type: "tool_call", toolName: "bash", input, toolCallId: "env" }, ctx)).toBeUndefined();
			await writeFile(shellConfig, JSON.stringify({ environment: { inherit: false } }));
			await rename(path.join(venv, "pyvenv.cfg"), path.join(venv, "removed.cfg"));
			expect(textResult(await tool(input))).toContain(`seen:|remote|${venv}|${sessionManager.getSessionId()}`);
			await rename(path.join(venv, "removed.cfg"), path.join(venv, "pyvenv.cfg"));
			expect(textResult(await tool({ ...input }))).toContain(`seen:||${venv}|${sessionManager.getSessionId()}`);
			const data: Buffer[] = [];
			await ws.shell.execBash('printf "%s|%s" "$OPI_TEST_TOKEN" "$OPI_TEST_PROJECT"', b => data.push(b));
			expect(Buffer.concat(data).toString()).toBe("fixture|remote");
		} finally { vi.unstubAllEnvs(); await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); await ws.dispose(); }
	}, 15000);
	it("工具审批、执行和手动 Bash 使用同一份远端技能", async () => {
		const skill = path.join(root, ".pi/skills/check");
		await mkdir(skill, { recursive: true });
		await writeFile(path.join(skill, "SKILL.md"), "---\nname: check\ndescription: Check workspace\n---\nRun check.sh");
		await writeFile(path.join(skill, "check task.sh"), 'printf "%s:%s" "$PWD" "$HOME"');
		await symlink(dir, path.join(skill, "outside"));
		const config = path.join(dir, "shell-approval.jsonc");
		await writeFile(config, JSON.stringify({ tools: { shell: { default_action: "allow", facts: {
			protect: { action: "deny", path_globs: ["**/.pi/skills/check/SKILL.md"], reason: "protected skill" },
		} } } }));
		const sessionManager = SessionManager.inMemory(dir);
		let trusted = true;
		const ctx = { cwd: dir, sessionManager, isProjectTrusted: () => trusted, hasUI: true, ui: { select: async () => "Allow once" } };
		const session = createRemoteSession(workspace, dir, { contextFiles: false, skills: "discover" });
		const { handlers, registered } = registerExtension(sessionTools(session), { registerFlag() {},
			getAllTools: () => [{ name: "bash", sourceInfo: { path: "<inline:tools-runtime>" } }],
			appendEntry: sessionManager.appendCustomEntry.bind(sessionManager), sendMessage() {},
		});
		const command = 'bash "skill://check/check task.sh"';
		const approve = (input: { command: string; workdir?: string }) => handlers.get("tool_call")?.({ type: "tool_call", toolName: "bash", input, toolCallId: "bash-1" }, ctx);
		vi.stubEnv("PI_APPROVAL_GATE_CONFIG", config);
		try {
			await handlers.get("resources_discover")?.({}, ctx);
			await handlers.get("input")?.({ text: "/skill:check" }, ctx);
			expect(await approve({ command: "echo changed > skill://check/SKILL.md" })).toMatchObject({ block: true, reason: expect.stringContaining("protected skill") });
			const input = { command, workdir: "skill://check" };
			expect(await approve(input)).toBeUndefined();
			expect(textResult(await executeTool(registered, "bash", input, ctx))).toContain(`${skill}:${dir}`);
			const manual = await handlers.get("user_bash")?.({ command }, ctx) as UserBashEventResult;
			if (!manual.operations) throw new Error("Missing remote Bash");
			let output = "";
			expect(await manual.operations.exec(command, dir, { onData: chunk => { output += chunk; } })).toEqual({ exitCode: 0 });
			expect(output).toBe(`${root}:${dir}`);
			expect(await approve({ command: "cat skill://check/outside/known" })).toMatchObject({ block: true, reason: expect.stringContaining("escapes") });
			expect(await approve({ command: "echo start > skill://check/missing" })).toMatchObject({ block: true, reason: expect.stringContaining("does not exist") });
			trusted = false;
			await expect(manual.operations.exec(command, dir, { onData() {} })).rejects.toThrow("not authorized");
		} finally { vi.unstubAllEnvs(); await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); }
	});
	it("长任务等待期间同一工作区可以提交文件写入", async () => {
		const ready = Promise.withResolvers<void>();
		const command = workspace.shell.execBash("echo ready; until test -f rendezvous; do sleep 0.05; done; cat rendezvous", () => ready.resolve(), AbortSignal.timeout(6000));
		await Promise.race([ready.promise, command]);
		const files = workspace.fileTools(() => loadLspConfigResult(workspace.configProject));
		try {
			expect(await files.execute(["write", { path: "rendezvous", content: "ok" }], {
				sessionId: "concurrent", config: await fileConfig(), pathAccess: { mounts: [], managedSchemes: [] },
			})).toMatchObject({ status: "written" });
		} finally { await files.dispose(); }
		expect(await command).toEqual({ exitCode: 0 });
	});
	it("远端连接进程退出后不重放已发出的命令", async () => {
		const other = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: root });
		try {
			await expect(other.shell.execBash('echo once >> journal; kill -TERM "$PPID"; sleep 3', () => {})).rejects.toThrow("outcome unknown");
			await expect(other.shell.execBash("echo twice >> journal", () => {})).rejects.toThrow("SSH connection closed");
			expect(await readFile(path.join(root, "journal"), "utf8")).toBe("once\n");
		} finally { await other.dispose(); }
	});
	it("SSH 工作区断开时停止在途任务", async () => {
		const other = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: root });
		const ready = Promise.withResolvers<void>();
		const running = other.shell.execBash("echo ready; sleep 1; touch after-disconnect", () => ready.resolve());
		const status = expect(running).rejects.toThrow("outcome unknown");
		try {
			await ready.promise;
			await other.dispose();
			await status;
			await new Promise(resolve => setTimeout(resolve, 1100));
			await expect(readFile(path.join(root, "after-disconnect"))).rejects.toMatchObject({ code: "ENOENT" });
		} finally { await other.dispose(); }
	});
	it("取消后远端进程组不再执行后续写入", async () => {
		const abort = new AbortController();
		const run = workspace.shell.execBash("(sleep 0.4; touch unexpected) & echo ready; wait", () => abort.abort(), abort.signal);
		await expect(run).rejects.toMatchObject({ name: "AbortError" });
		await new Promise((resolve) => setTimeout(resolve, 500));
		await expect(readFile(path.join(root, "unexpected"))).rejects.toMatchObject({ code: "ENOENT" });
	});
});
