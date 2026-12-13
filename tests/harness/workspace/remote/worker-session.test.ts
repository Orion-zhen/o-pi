import { spawn } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer, type Server } from "node:http";
import { McpServerConnection, McpOAuthCredentialStore, McpServerLog } from "../../../../src/harness/tools/mcp/client/connection.ts";
import { STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { remoteMcp } from "../../../../src/harness/tools/mcp/remote.ts";
import { expect, it, onTestFinished } from "vitest";
import { CONFIG_DEFINITIONS } from "../../../../src/harness/config/loader.ts";
import { loadLspConfigResult } from "../../../../src/harness/workspace/lsp/config/loader.ts";
import { openWorkerSession, type WorkerProcess } from "../../../../src/harness/workspace/remote/client/session.ts";
import { RemoteFileTools } from "../../../../src/harness/tools/files/workspace/remote-tools.ts";
import { fileConfig } from "../../../helpers/file-config.ts";
import { RemoteFileSystem } from "../../../../src/harness/workspace/remote/client/filesystem.ts";
import { remoteProjectResources } from "../../../../src/harness/workspace/remote/client/project-resources.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const project = useTempDir("opi-worker-session-");
preserveEnv("PI_CODING_AGENT_DIR");
const worker = fileURLToPath(new URL("../../../../src/remote-worker/main.ts", import.meta.url));
function launch(env = process.env): WorkerProcess {
	return { child: spawn("bun", [worker], { stdio: "pipe", env, windowsHide: true }), label: "Worker",
		spawnError: error => error.message, exitMessage: (_code, stderr) => stderr };
}

it("握手后取消启动信号不影响文件预览", async () => {
	const root = await realpath(project.path);
	const content = Buffer.from([0, 10, 13, 255]);
	await writeFile(path.join(root, "preview.bin"), content);
	const controller = new AbortController();
	const { info, session } = await openWorkerSession(launch(), root, controller.signal);
	try {
		controller.abort();
		expect(info).toMatchObject({ root, platform: process.platform });
		const files = new RemoteFileSystem(session, info.paths);
		const signal = new AbortController().signal;
		const file = "preview.bin";
		const stat = await files.previewStat(file, signal);
		if (!stat) throw new Error("缺少预览文件");
		expect(await files.readPreview(file, stat.version, 0, stat.sizeBytes, signal)).toEqual(content);
	} finally { await session.dispose(); }
});

it("取消尚未完成的握手时回收 worker", async () => {
	const process = launch();
	const controller = new AbortController();
	const opening = openWorkerSession(process, project.path, controller.signal);
	controller.abort(new Error("cancelled startup"));
	await expect(opening).rejects.toBe(controller.signal.reason);
	expect(process.child.exitCode !== null || process.child.signalCode !== null).toBe(true);
});

it("手动 Bash 执行多行长命令并返回输出和退出码", async () => {
	const { session } = await openWorkerSession(launch(), project.path);
	try {
		const script = `value='${"x".repeat(9000)}'\nprintf '%s' "\${#value}"\nexit 23`;
		await expect(session.collect(["bash", script, []], 100)).resolves.toEqual({ value: 23, bytes: Buffer.from("9000") });
	} finally { await session.dispose(); }
});

it("手动 Bash 退出后仍按顺序发完跨帧输出，再返回退出码", async () => {
	const payload = Buffer.alloc(512 * 1024);
	for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
	await writeFile(path.join(project.path, "bulk.bin"), payload);
	const { session } = await openWorkerSession(launch(), project.path);
	try {
		const command = "printf A >&2; cat bulk.bin; printf Z >&2; exit 255";
		const { bytes, value } = await session.collect(["bash", command, []], payload.length + 2);
		expect(value).toBe(255);
		expect(bytes.equals(Buffer.concat([Buffer.from("A"), payload, Buffer.from("Z")]))).toBe(true);
	} finally { await session.dispose(); }
});

it("取消手动 Bash 后同一连接仍能执行命令", async () => {
	const { session } = await openWorkerSession(launch(), project.path);
	const controller = new AbortController();
	try {
		const running = session.request(["bash", "echo ready; sleep 30", []], () => controller.abort(), controller.signal);
		await expect(running).rejects.toMatchObject({ code: "ABORT_ERR" });
		await expect(session.request(["bash", "exit 4", []])).resolves.toBe(4);
	} finally { await session.dispose(); }
});

it.skipIf(process.platform === "win32")("登录 PATH 的首项目录不存在时仍可使用后续 Bash", async () => {
	const env = { ...process.env, PATH: `${path.join(project.path, "missing")}${path.delimiter}${process.env.PATH}` };
	const { session } = await openWorkerSession(launch(env), project.path);
	try { await expect(session.request(["bash", "exit 23", []])).resolves.toBe(23); }
	finally { await session.dispose(); }
});

it("远端 LSP 项目配置可缺省，写入后同一会话可读取", async () => {
	const file = path.join(project.path, ".pi", "configs", "lsp.jsonc");
	await mkdir(path.dirname(file), { recursive: true });
	const { info, session } = await openWorkerSession(launch(), project.path);
	try {
		const resources = remoteProjectResources(session, info.paths);
		await expect(resources.configProject(CONFIG_DEFINITIONS.lsp)).resolves.toBeUndefined();
		await writeFile(file, "{}");
		await expect(resources.configProject(CONFIG_DEFINITIONS.lsp)).resolves.toEqual({ path: file, content: "{}" });
	} finally { await session.dispose(); }
});

it("远端项目 LSP 配置读取失败不误报用户配置，仍可写入普通文件", async () => {
	process.env.PI_CODING_AGENT_DIR = path.join(project.path, "agent");
	const file = path.join(project.path, ".pi", "configs", "lsp.jsonc");
	await mkdir(file, { recursive: true });
	const { info, session } = await openWorkerSession(launch(), project.path);
	try {
		const resources = remoteProjectResources(session, info.paths);
		const files = new RemoteFileTools(session, () => loadLspConfigResult(resources.configProject));
		const report = await files.report(project.path, ["status"]);
		expect(report.text).toContain(file);
		expect(report.text).not.toContain("\nconfig: ");
		const options = { config: await fileConfig(), sessionId: "lsp", pathAccess: { mounts: [], managedSchemes: [] } };
		await expect(files.execute(["write", { path: "note.ts", content: "export {};" }], options)).resolves.toMatchObject({ status: "written" });
		await files.dispose();
	} finally { await session.dispose(); }
});

it("同一连接按完整记录读取跨帧模板和目录项", async () => {
	await mkdir(path.join(project.path, ".git"));
	const dir = path.join(project.path, ".pi", "prompts");
	await mkdir(dir, { recursive: true });
	const content = "跨帧模板".repeat(12000);
	await writeFile(path.join(dir, "large.md"), content);
	await writeFile(path.join(dir, "small.md"), "small");
	const { info, session } = await openWorkerSession(launch(), project.path);
	try {
		const files = new RemoteFileSystem(session, info.paths);
		const resources = remoteProjectResources(session, info.paths);
		const templates = new Map<string, string>();
		const [entries] = await Promise.all([
			files.readdir(dir),
			resources.promptTemplates(file => templates.set(info.paths.basename(file.path), file.content)),
		]);
		expect(entries.map(entry => entry.name).sort()).toEqual(["large.md", "small.md"]);
		expect(templates).toEqual(new Map([["large.md", content], ["small.md", "small"]]));
	} finally { await session.dispose(); }
});

it("MCP 转发跨帧消息，服务报错后仍能使用工作区", async () => {
	const root = project.path;
	await mkdir(path.join(root, ".pi"));
	await writeFile(path.join(root, ".pi/mcp.json"), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: ["server.cjs"] } } }));
	await writeFile(path.join(root, "server.cjs"), `
		process.stdin.once("data", () => {
			for (const size of [64 * 1024, 42]) {
				console.log(JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { data: "x".repeat(size) } }));
			}
			console.log("not JSON");
		});
	`);
	const { session } = await openWorkerSession(launch(), root);
	try {
		await session.request(["mcp", ["catalog"]]);
		const ready = Promise.withResolvers<void>();
		const sizes: number[] = [];
		const opening = session.collect(["mcp", ["open", "connection", "fixture"]], 128 * 1024, undefined, bytes => {
			if (!bytes.length) ready.resolve();
			else sizes.push(JSON.parse(bytes.toString()).params.data.length);
		});
		await Promise.race([ready.promise, opening]);
		await session.request(["mcp", ["send", "connection", { jsonrpc: "2.0", method: "notifications/initialized" }]]);
		await expect(opening).rejects.toThrow(/JSON/iu);
		expect(sizes).toEqual([64 * 1024, 42]);
		await expect(session.request(["workspace-is-directory"])).resolves.toBe(true);
	} finally { await session.dispose(); }
});

async function withProjectConnection(config: { url: string } | { command: string; args: string[] }, use: (connection: McpServerConnection) => Promise<void>) {
	const root = project.path;
	const projectFile = path.join(root, ".pi/mcp.json");
	await mkdir(path.dirname(projectFile));
	await writeFile(projectFile, JSON.stringify({ mcpServers: { fixture: config } }));
	const { session } = await openWorkerSession(launch(), root);
	try {
		const mcp = remoteMcp(session, projectFile);
		const entry = (await mcp.loadConfig({ cwd: root, isProjectTrusted: () => true })).servers.find(e => e.name === "fixture");
		if (!entry) throw new Error("项目服务未加载");
		const connection = new McpServerConnection({
			entry, cwd: path.join(root, "host"), createTransport: mcp.createTransport,
			credentials: new McpOAuthCredentialStore(), log: new McpServerLog(path.join(root, "mcp.log")),
			async providerToken() { return undefined; }, onTools() {}, onChange() {},
		});
		try { await use(connection); } finally { await connection.close(); }
	} finally { await session.dispose(); }
}

it("只支持无状态协议的远端 stdio 服务能被发现并列出工具", async () => {
	await writeFile(path.join(project.path, "server.cjs"), `
		require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
			const { id, method } = JSON.parse(line);
			const response = method === "server/discover" ? { result: { supportedVersions: [${JSON.stringify(STATELESS_PROTOCOL_VERSION)}], capabilities: { tools: {} } } }
				: method === "tools/list" ? { result: { tools: [{ name: "search", inputSchema: { type: "object" } }] } }
				: { error: { code: -32601, message: "method not found" } };
			console.log(JSON.stringify({ jsonrpc: "2.0", id, ...response }));
		});
	`);
	await withProjectConnection({ command: process.execPath, args: ["server.cjs"] }, async connection => {
		await connection.getClient();
		expect(connection.tools.map(tool => tool.name)).toEqual(["search"]);
	});
});

async function listen(server: Server) {
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(() => { server.closeAllConnections(); return server[Symbol.asyncDispose](); });
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("缺少监听端口");
	return `http://127.0.0.1:${address.port}`;
}

it("远端 HTTP 服务更新工具列表后，可调用新工具读取工作区根目录", async () => {
	const root = await realpath(project.path);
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
	await withProjectConnection({ url: await listen(server) }, async connection => {
		await connection.getClient();
		await expect.poll(() => connection.tools.map(tool => tool.name)).toContain("root");
		const result = await connection.callTool("root", { label: "docs" }, {});
		expect(result.structuredContent).toEqual({ roots: [{ uri: pathToFileURL(root).href, name: path.basename(root) }], label: "docs" });
	});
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
	await withProjectConnection({ url: await listen(server) }, async connection => {
		await expect(connection.callTool("test", {}, {})).resolves.toMatchObject({ content: [{ text: "done" }] });
	});
});

it("同批远端写入可以分别开启和关闭进度", async () => {
	const { session } = await openWorkerSession(launch(), project.path);
	try {
		const files = new RemoteFileTools(session, async () => ({ path: "lsp.jsonc", error: "disabled" }));
		const options = { config: await fileConfig(), sessionId: "batch", pathAccess: { mounts: [], managedSchemes: [] } };
		const statuses: string[] = [];
		await files.batches.capture(["a", "b"]);
		await Promise.all([files.batches.started("a"), files.batches.started("b")]);
		const results = await Promise.all([
			files.execute(["write", { path: "a.txt", content: "first" }], options, { id: "a", onUpdate: event => statuses.push(event.status) }),
			files.execute(["write", { path: "b.txt", content: "second" }], options, { id: "b", onUpdate: undefined }),
		]);
		expect(results).toMatchObject([{ status: "written" }, { status: "written" }]);
		expect(statuses).toContain("writing");
		await files.dispose();
	} finally { await session.dispose(); }
});
