import { spawn } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type McpServerConfig, STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { expect, it, onTestFinished, vi } from "vitest";
import { findPowerShell } from "../../../../src/harness/platform/process/shell-config.ts";
import { createRemoteSession } from "../../../../src/harness/runtime/workspace-bindings/remote/session.ts";
import { workspaceApprovalPaths } from "../../../../src/harness/tools/approval/request/path.ts";
import { McpServerConnection, McpOAuthCredentialStore, McpServerLog } from "../../../../src/harness/tools/mcp/client/connection.ts";
import { openWorkerSession, type WorkerProcess } from "../../../../src/harness/workspace/remote/client/session.ts";
import * as ssh from "../../../../src/harness/workspace/remote/connections/ssh/launch.ts";
import { openRemoteWorkspace } from "../../../../src/harness/workspace/remote/workspace.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";
import { progressUpdate } from "../../tools/files/fixture.ts";
import { remoteTools } from "./tools.ts";

const project = useTempDir("opi-worker-session-");
const host = useTempDir("opi-worker-host-");
const configFile = useTestConfigs();
const worker = fileURLToPath(new URL("../../../../src/remote-worker/main.ts", import.meta.url));
function launch(env = process.env): WorkerProcess {
	return { child: spawn("bun", [worker], { stdio: "pipe", env, windowsHide: true }), label: "Worker",
		spawnError: error => error.message, exitMessage: (_code, stderr) => stderr };
}

async function openWorkspace(env = process.env, signal?: AbortSignal) {
	using _launch = vi.spyOn(ssh, "launch").mockImplementation(() => launch(env));
	const workspace = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: project.path }, signal);
	onTestFinished(workspace.dispose);
	return workspace;
}

it("审批使用 worker 解析的临时目录原路径和真实路径", async () => {
	const root = path.join(project.path, "temp"), link = path.join(project.path, "alias");
	await mkdir(root);
	await symlink(root, link, "junction");
	const workspace = await openWorkspace({ ...process.env, TMPDIR: link, TEMP: link });
	const { isTemporaryPath } = workspaceApprovalPaths(createRemoteSession(workspace).site);
	expect(isTemporaryPath(path.join(link, "job"))).toBe(true);
	expect(isTemporaryPath(path.join(root, "job"))).toBe(true);
	expect(isTemporaryPath(project.path)).toBe(false);
});

it("握手后取消启动信号不影响文件预览", async () => {
	const content = Buffer.from([0, 10, 13, 255]);
	await writeFile(path.join(project.path, "preview.bin"), content);
	const controller = new AbortController();
	const workspace = await openWorkspace(process.env, controller.signal);
	controller.abort();
	const signal = new AbortController().signal;
	const { source } = await workspace.openPreview("preview.bin", signal);
	if (!source) throw new Error("缺少预览文件");
	try { expect(await source.read(0, source.size, signal)).toEqual(content); }
	finally { await source.close(); }
});

it("取消尚未完成的握手时回收 worker", async () => {
	const process = launch();
	const controller = new AbortController();
	const opening = openWorkerSession(process, project.path, controller.signal);
	controller.abort(new Error("cancelled startup"));
	await expect(opening).rejects.toBe(controller.signal.reason);
	expect(process.child.exitCode !== null || process.child.signalCode !== null).toBe(true);
});

it.runIf(findPowerShell())("远端不继承登录环境时，PowerShell 默认关闭遥测", async () => {
	await writeFile(configFile("shell-tools"), JSON.stringify({ environment: { inherit: false } }));
	const workspace = await openWorkspace({ ...process.env, POWERSHELL_TELEMETRY_OPTOUT: "0" });
	await using session = remoteTools(workspace, host.path);
	const input = { command: "Write-Output $env:POWERSHELL_TELEMETRY_OPTOUT" };
	expect(await session.tools.approve({ type: "tool_call", toolName: "powershell", toolCallId: "powershell-1", input }, session.ctx)).toBeUndefined();
	expect((await session.run("powershell", input)).structuredContent).toMatchObject({ exit_code: 0, output: expect.stringMatching(/^1\s*$/u) });
});

it("手动 Bash 按顺序返回多行命令的跨帧输出、诊断和退出码", async () => {
	const PATH = `${path.join(project.path, ".venv", "bin")}${path.delimiter}${process.env.PATH}`;
	await using session = remoteTools(await openWorkspace({ ...process.env, PATH }), host.path);
	const line = "x".repeat(9000);
	const command = `line='${line}'\nfor i in 1 2 3 4 5; do echo "$line"; done\necho failed >&2\nexit 1`;
	const chunks: Buffer[] = [];
	expect(await session.bash(command, chunk => chunks.push(chunk))).toBe(1);
	expect(Buffer.concat(chunks).toString()).toBe(`${line}\n`.repeat(5) + "failed\n");
});

it("取消手动 Bash 后同一连接仍能执行命令", async () => {
	await using session = remoteTools(await openWorkspace(), host.path);
	const controller = new AbortController();
	const running = session.bash("echo ready; sleep 30", () => controller.abort(), controller.signal);
	await expect(running).rejects.toMatchObject({ code: "ABORT_ERR" });
	let output = "";
	expect(await session.bash("echo done", chunk => { output += chunk; })).toBe(0);
	expect(output).toBe("done\n");
});

it("远端项目 LSP 配置错误不影响写入，修复后可重载", async () => {
	const file = path.join(project.path, ".pi", "configs", "lsp.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, "{broken");
	await using session = remoteTools(await openWorkspace(), host.path);
	const ctx = { ...session.ctx, ui: { notify: vi.fn() } };
	await session.tools.lsp("status", ctx);
	expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining(`config: ${file}\nlast error:`), "info");
	expect((await session.run("write", { path: "note.ts", content: "export {};" })).details).toMatchObject({ status: "written" });
	await writeFile(file, "{}");
	await session.tools.lsp("reload", ctx);
	await session.tools.lsp("status", ctx);
	expect(ctx.ui.notify).toHaveBeenLastCalledWith(expect.stringContaining(`config: ${file}\nservers:`), "info");
});

it("同批写入中一项被审批拒绝，另一项仍返回进度并完成写入", async () => {
	const locked = path.join(project.path, "locked.txt");
	await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { write: { facts: {
		locked: { path_globs: [locked], action: "deny", reason: "locked file" },
	} } } }));
	await using session = remoteTools(await openWorkspace(), host.path);
	const { tools, ctx } = session;
	const files = ["note.txt", "locked.txt"];
	await tools.files.captureGroup(files.map(id => ({ id, name: "write" })));
	const progress = vi.fn();
	const results = await Promise.all(files.map(async id => {
		const input = { path: id, content: "saved" };
		const call = { toolName: "write", toolCallId: id };
		const blocked = await tools.approve({ type: "tool_call", ...call, input }, ctx);
		const result = blocked ?? await session.run("write", input, undefined, progress, id);
		await tools.files.toolEnd({ type: "tool_execution_end", ...call, isError: !!blocked, result });
		return result;
	}));
	expect(results).toMatchObject([{ details: { status: "written" } }, { block: true }]);
	expect(progress).toHaveBeenCalledWith(progressUpdate({ status: "writing" }));
	expect(await readFile(path.join(project.path, "note.txt"), "utf8")).toBe("saved");
	await expect(readFile(locked)).rejects.toMatchObject({ code: "ENOENT" });
});

it("同一连接并发读取跨帧模板和目录项", async () => {
	const dir = path.join(project.path, ".pi", "prompts");
	await mkdir(dir, { recursive: true });
	const content = "跨帧模板".repeat(12000);
	await writeFile(path.join(dir, "large.md"), content);
	await writeFile(path.join(dir, "small.md"), "small");
	const workspace = await openWorkspace();
	const templates = new Map<string, string>();
	const [entries] = await Promise.all([
		workspace.native.readdir(dir),
		workspace.promptTemplates(file => templates.set(path.basename(file.path), file.content)),
	]);
	expect(entries.map(entry => entry.name).sort()).toEqual(["large.md", "small.md"]);
	expect(templates).toEqual(new Map([["large.md", content], ["small.md", "small"]]));
});

async function projectConnection(config: McpServerConfig) {
	const projectFile = path.join(project.path, ".pi/mcp.json");
	await mkdir(path.dirname(projectFile));
	await writeFile(projectFile, JSON.stringify({ mcpServers: { fixture: config } }));
	const workspace = await openWorkspace();
	const { mcp } = createRemoteSession(workspace);
	const { servers } = await mcp.loadConfig({ cwd: host.path, isProjectTrusted: () => true });
	const entry = servers.find(e => e.name === "fixture");
	if (!entry) throw new Error("项目服务未加载");
	const connection = new McpServerConnection({
		entry, cwd: host.path, createTransport: mcp.createTransport,
		credentials: new McpOAuthCredentialStore(), log: new McpServerLog(path.join(host.path, "mcp.log")),
		async providerToken() { return undefined; }, onTools() {}, onChange() {},
	});
	onTestFinished(() => connection.close());
	return { connection, workspace };
}

it("远端 stdio 协商失败后重启服务，发现无状态工具并读取跨帧结果", async () => {
	await writeFile(path.join(project.path, "server.cjs"), `
		let rejected = false;
		require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
			const { id, method } = JSON.parse(line);
			if (method === "initialize") rejected = true;
			const response = method === "server/discover" && !rejected ? { result: { supportedVersions: [${JSON.stringify(STATELESS_PROTOCOL_VERSION)}], capabilities: { tools: {} } } }
				: method === "tools/list" ? { result: { tools: [{ name: "search", inputSchema: { type: "object" } }] } }
				: method === "tools/call" ? { result: { content: [{ type: "text", text: "x".repeat(65536) }] } }
				: { error: { code: -32601, message: "method not found" } };
			console.log(JSON.stringify({ jsonrpc: "2.0", id, ...response }));
		});
	`);
	const { connection } = await projectConnection({ command: process.execPath, args: ["server.cjs"] });
	await connection.getClient();
	expect(connection.tools.map(tool => tool.name)).toEqual(["search"]);
	expect((await connection.callTool("search", {}, {})).content).toEqual([{ type: "text", text: "x".repeat(65536) }]);
});

async function listen(server: Server) {
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(() => { server.closeAllConnections(); return server[Symbol.asyncDispose](); });
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("缺少监听端口");
	return `http://127.0.0.1:${address.port}`;
}

it("远端 HTTP 由 worker 携带凭据重试，认证失败后工作区仍可用", async () => {
	const headers: (string | undefined)[] = [];
	const server = createServer((req, res) => {
		headers.push(req.headers.authorization);
		res.writeHead(headers.length === 1 ? 503 : 401).end("private-body");
	});
	const config = { url: `${await listen(server)}/secret`, headers: { Authorization: "Bearer worker-token" }, timeout: 2 };
	const { connection, workspace } = await projectConnection(config);
	await expect(connection.getClient()).rejects.toThrow("requires authentication");
	expect(headers).toEqual(["Bearer worker-token", "Bearer worker-token"]);
	expect(connection.entry.config).toEqual({ timeout: 2 });
	expect(connection.oauthUrl).toBeUndefined();
	expect(connection.status).toEqual({ state: "failed", error: "MCP server requires authentication" });
	expect(await workspace.isWorkspaceDirectory(new AbortController().signal)).toBe(true);
});

it("远端 HTTP 服务更新工具列表后，可调用新工具读取工作区根目录", async () => {
	let available = false;
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const { id, method, params } = JSON.parse(body);
		res.setHeader("content-type", "application/json");
		if (method === "initialize") {
			res.writeHead(400).end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32020, message: "stateless only" } }));
			return;
		}
		if (method === "subscriptions/listen") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			available = true;
			const _meta = { "io.modelcontextprotocol/subscriptionId": id };
			res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged", params: { _meta, notifications: params.notifications } })}\n\n`);
			res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: { _meta } })}\n\n`);
			return;
		}
		let result: unknown;
		if (method === "server/discover") result = { supportedVersions: [STATELESS_PROTOCOL_VERSION], capabilities: { tools: { listChanged: true } } };
		else if (method === "tools/list") result = { tools: available ? [{ name: "root", inputSchema: { type: "object", properties: { label: { type: "string", "x-mcp-header": "Label" } } } }] : [] };
		else {
			result = params.inputResponses ? { content: [], structuredContent: { ...params.inputResponses.dir, label: req.headers["mcp-param-label"] } } : { resultType: "input_required", inputRequests: { dir: { method: "roots/list" } }, requestState: "root" };
		}
		res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
	});
	const { connection } = await projectConnection({ url: await listen(server) });
	await connection.getClient();
	await expect.poll(() => connection.tools.map(tool => tool.name)).toContain("root");
	const result = await connection.callTool("root", { label: "docs" }, {});
	expect(result.structuredContent).toEqual({ roots: [{ uri: pathToFileURL(project.path).href, name: path.basename(project.path) }], label: "docs" });
});

it("远端 HTTP 会话过期后，工具调用在新会话完成", async () => {
	let initialized = 0;
	const server = createServer(async (req, res) => {
		if (req.method !== "POST") { res.writeHead(405).end(); return; }
		let body = "";
		for await (const chunk of req) body += chunk;
		const { id, method, params } = JSON.parse(body);
		res.setHeader("content-type", "application/json");
		if (method === "initialize") {
			res.setHeader("mcp-session-id", `session-${++initialized}`);
			res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } }));
		} else if (method === "notifications/initialized") res.writeHead(202).end();
		else if (method === "tools/list") res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { tools: [{ name: "test", inputSchema: { type: "object" } }] } }));
		else if (method === "tools/call") {
			if (req.headers["mcp-session-id"] === "session-2") res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "done" }] } }));
			else res.writeHead(404).end("session expired");
		} else res.writeHead(400).end();
	});
	const { connection } = await projectConnection({ url: await listen(server) });
	await expect(connection.callTool("test", {}, {})).resolves.toMatchObject({ content: [{ text: "done" }] });
});
