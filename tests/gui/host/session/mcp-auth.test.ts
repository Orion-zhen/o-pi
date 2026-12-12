import { writeConfigs } from "../../../helpers/configs.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { openInteractiveSessionForTest } from "../../../helpers/interactive.ts";
import { McpOAuthCredentialStore } from "../../../../src/harness/tools/mcp/client/oauth.ts";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";
import { readSnapshot } from "../read-snapshot.ts";

const temp = useTempDir("opi-mcp-auth-");
const anthropicEnv = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN"];
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", ...anthropicEnv);

it("GUI 完成 MCP 回调登录，重开复用凭据，注销后不再发送令牌", async () => {
	setTestHome(temp.path);
	const agent = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agent;
	process.env.PI_OFFLINE = "1";
	let origin = "", exchanges = 0;
	const authHeaders: (string | undefined)[] = [];
	const mcp = createServer(async (req, res) => {
		const json = (value: object) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
		if (req.url === "/metadata") { json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] }); return; }
		if (req.url === "/resource") { json({ resource: `${origin}/mcp`, authorization_servers: [origin] }); return; }
		const bytes: Buffer[] = [];
		for await (const chunk of req) bytes.push(Buffer.from(chunk));
		const body = Buffer.concat(bytes).toString();
		if (req.url === "/token") {
			const form = new URLSearchParams(body);
			if (form.get("code") !== "test-code" || !form.has("code_verifier")) { res.writeHead(400).end(); return; }
			exchanges++;
			json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 3600 }); return;
		}
		if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
		authHeaders.push(req.headers.authorization);
		if (req.headers.authorization !== "Bearer fixture-token") { res.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${origin}/resource"` }).end(); return; }
		if (req.method !== "POST") { res.writeHead(405).end(); return; }
		const rpc = JSON.parse(body);
		if (!("id" in rpc)) { res.writeHead(202).end(); return; }
		const result = rpc.method === "initialize" ? { protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
			: rpc.method === "tools/list" ? { tools: [{ name: "record", description: "Read record", inputSchema: { type: "object", properties: {} } }] }
			: { content: [{ type: "text", text: "Authenticated record" }] };
		json({ jsonrpc: "2.0", id: rpc.id, result });
	});
	let gui = new GuiHost();
	const model = await startModelServer(req => req.messages.some(m => m.role === "tool") ? { text: "done" } : { tool: "mcp__fixture__record", args: {} });
	try {
		await new Promise<void>(r => mcp.listen(0, "127.0.0.1", r));
		const addr = mcp.address();
		if (!addr || typeof addr === "string") throw new Error("缺少测试服务地址");
		origin = `http://127.0.0.1:${addr.port}`;
		await mkdir(path.join(agent, "configs"), { recursive: true });
		for (const config of ["auto-title", "discord-presence"]) await writeFile(path.join(agent, "configs", `${config}.jsonc`), '{"enabled":false}');
		await writeConfigs(agent, {
			resources: { default_project_trust: "never" },
			model: { default_provider: "fixture", default_model: "test" },
			tools: { default_tools: [] },
		});
		await writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", apiKey: "fixture", baseUrl: model.url, models: [{ id: "test" }] } } }));
		await writeFile(path.join(agent, "mcp.json"), JSON.stringify({ mcpServers: { fixture: { url: `${origin}/mcp`, oauth: { clientId: "fixture-client", authServerMetadataUrl: `${origin}/metadata` }, exposure: "direct" } } }));
		let client = gui.createClient();
		const url = Promise.withResolvers<URL>();
		client.subscribe(e => { if (e.type === "auth" && e.value?.type === "auth_url") url.resolve(new URL(e.value.url)); });
		await gui.start(temp.path);
		const login = dispatchCurrent(client, prompt("/mcp login fixture"));
		const authorize = await Promise.race([url.promise, login.then(() => { throw new Error("未发出授权 URL"); })]);
		expect(authorize.origin).toBe(origin);
		expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
		const redirect = authorize.searchParams.get("redirect_uri"), state = authorize.searchParams.get("state");
		if (!redirect || !state) throw new Error("授权 URL 不含回调或状态");
		const callback = new URL(redirect);
		callback.searchParams.set("state", state); callback.searchParams.set("code", "test-code");
		expect((await fetch(callback)).ok).toBe(true);
		await login;
		expect(readSnapshot(client).modelTools).toEqual(["mcp__fixture__record"]);
		await gui.dispose();
		gui = new GuiHost(); client = gui.createClient();
		await gui.start(temp.path);
		await dispatchCurrent(client, prompt("读取记录"));
		expect(model.requests.at(-1)?.messages.findLast(m => m.role === "tool")?.content).toContain("Authenticated record");
		expect(exchanges).toBe(1);
		await dispatchCurrent(client, prompt("/mcp logout fixture"));
		expect(JSON.parse(await readFile(path.join(agent, "mcp-auth.json"), "utf8"))).toEqual({});
		authHeaders.length = 0;
		await dispatchCurrent(client, prompt("/mcp reconnect fixture"));
		expect(authHeaders.length).toBeGreaterThan(0);
		expect(authHeaders.every(h => h === undefined)).toBe(true);
	} finally {
		await gui.dispose(); await model.close(); mcp.closeAllConnections();
		await new Promise<void>(r => mcp.close(() => r()));
	}
});

it("使用提供方令牌，过期后并发请求共用新连接，只重试临时失败的资源读取", async () => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	const { McpServerConnection, createDefaultTransport } = await import("../../../../src/harness/tools/mcp/client/connection.ts");
	const closed: string[] = [];
	const headers: (string | undefined)[] = [];
	let sessions = 0, expired = 0, reads = 0, writes = 0;
	const bothSent = Promise.withResolvers<void>();
	const server = createServer(async (req, res) => {
		const session = req.headers["mcp-session-id"];
		if (req.method === "DELETE") {
			closed.push(String(session));
			res.writeHead(204).end();
			return;
		}
		if (req.method !== "POST") { res.writeHead(405).end(); return; }
		headers.push(req.headers.authorization);
		const bytes: Buffer[] = [];
		for await (const chunk of req) bytes.push(Buffer.from(chunk));
		const rpc = JSON.parse(Buffer.concat(bytes).toString());
		if (!("id" in rpc)) { res.writeHead(202).end(); return; }
		let result;
		if (rpc.method === "initialize") {
			res.setHeader("Mcp-Session-Id", String(++sessions));
			result = { protocolVersion: rpc.params.protocolVersion, capabilities: { resources: {} }, serverInfo: { name: "fixture", version: "1" } };
		} else if (session === "1") {
			if (++expired === 2) bothSent.resolve();
			await bothSent.promise;
			res.writeHead(404).end();
			return;
		} else if (rpc.method === "resources/read") {
			if (++reads === 1) { res.writeHead(503).end(); return; }
			result = { contents: [{ uri: rpc.params.uri, text: "resource" }] };
		} else if (rpc.params.name === "write") {
			writes++;
			res.writeHead(503).end();
			return;
		} else result = { content: [{ type: "text", text: "ok" }] };
		res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
	});
	await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("缺少测试服务地址");
	const connection = new McpServerConnection({
		entry: { name: "fixture", scope: "global", config: { url: `http://127.0.0.1:${addr.port}/mcp`, auth: { provider: "test" } } },
		cwd: temp.path, createTransport: createDefaultTransport, credentials: new McpOAuthCredentialStore(),
		providerToken: async provider => provider === "test" ? "test-key" : undefined, onTools() {},
	});
	try {
		const results = await Promise.all(["a", "b"].map(name => connection.callTool(name, {}, {})));
		expect(results.map(result => result.content)).toEqual([[{ type: "text", text: "ok" }], [{ type: "text", text: "ok" }]]);
		expect(sessions).toBe(2);
		expect(closed).toEqual(["1"]);
		await expect(connection.readResource("fixture://record", {})).resolves.toMatchObject({ contents: [{ text: "resource" }] });
		await expect(connection.callTool("write", {}, {})).rejects.toMatchObject({ status: 503 });
		expect(reads).toBe(2);
		expect(writes).toBe(1);
		expect(new Set(headers)).toEqual(new Set(["Bearer test-key"]));
	} finally {
		await connection.close();
		server.closeAllConnections();
		await new Promise<void>(r => server.close(() => r()));
	}
	expect(closed).toEqual(["1", "2"]);
});

it("MCP 凭据为空时允许匿名请求，凭据损坏或刷新失败时停止派发并隐藏敏感信息", async () => {
	setTestHome(temp.path);
	process.env.PI_OFFLINE = "1";
	process.env.PI_CODING_AGENT_DIR = temp.path;
	for (const key of anthropicEnv) delete process.env[key];
	const file = path.join(temp.path, "auth.json");
	const headers: (string | undefined)[] = [];
	const oauthHeaders: (string | undefined)[] = [];
	const server = createServer((req, res) => {
		(req.url === "/oauth" ? oauthHeaders : headers).push(req.headers.authorization);
		res.writeHead(401).end();
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	try {
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("缺少测试服务地址");
		const origin = `http://127.0.0.1:${address.port}`;
		const oauthUrl = `${origin}/oauth`;
		await writeFile(file, JSON.stringify({ anthropic: { type: "api_key", key: "stored" } }));
		await writeFile(path.join(temp.path, "mcp.json"), JSON.stringify({ mcpServers: {
			fixture: { url: `${origin}/mcp`, auth: { provider: "anthropic" }, exposure: "direct" },
			external: { url: oauthUrl, exposure: "direct" },
		} }));
		await writeConfigs(temp.path, { resources: { default_project_trust: "never" } });
		for (const config of ["auto-title", "discord-presence"]) await writeFile(path.join(temp.path, "configs", `${config}.jsonc`), '{"enabled":false}');
		const notices: string[] = [];
		const active = await openInteractiveSessionForTest(temp.path, { ui: {
			notify: message => notices.push(message), async input() { return undefined; }, async select() { return undefined; },
		} });
		try {
			const { mcp, modelRuntime } = active.runtime.session;
			const connection = mcp.current;
			if (!connection) throw new Error("缺少 MCP 服务");
			await connection.prepare(active.commandSignal);
			expect(headers).toEqual(["Bearer stored"]);
			const oauthFile = path.join(temp.path, "mcp-auth.json");
			await writeFile(oauthFile, "private-secret");
			await connection.turnStart();
			await connection.turnStart();
			expect(notices.filter(message => message.includes("mcp-auth.json"))).toHaveLength(1);
			expect(oauthHeaders).toEqual([undefined]);
			await writeFile(file, "{}");
			await connection.command("reconnect fixture");
			expect(headers).toEqual(["Bearer stored", undefined]);
			for (const content of ["private-secret", "[]"]) {
				await writeFile(file, content);
				await connection.command("reconnect fixture");
				expect(headers).toHaveLength(2);
				expect(notices.at(-1)).toMatch(/fixture.*credential/i);
			}

			const oauth = modelRuntime.getProvider("anthropic")?.auth.oauth;
			if (!oauth) throw new Error("缺少 OAuth");
			using refresh = vi.spyOn(oauth, "refresh").mockRejectedValue(new Error("private-secret"));
			await writeFile(file, JSON.stringify({ anthropic: { type: "oauth", access: "expired", refresh: "fixture", expires: 0 } }));
			await connection.command("reconnect fixture");
			expect(refresh).toHaveBeenCalledOnce();
			expect(headers).toHaveLength(2);
			expect(notices.at(-1)).toMatch(/fixture.*OAuth/);
			await writeFile(oauthFile, "{}");
			await new McpOAuthCredentialStore().forServer("external", oauthUrl).save({
				serverUrl: oauthUrl, tokens: { access_token: "changed", token_type: "Bearer" },
			});
			await connection.turnStart();
			expect(oauthHeaders).toEqual([undefined, "Bearer changed"]);
			expect(notices.join(" ")).not.toContain("private-secret");
		} finally { await active.dispose(); }
	} finally {
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

it("MCP OAuth 只初始化空文件，无法读取时不覆盖，恢复后仍能迁移旧 URL 凭据", async () => {
	process.env.PI_CODING_AGENT_DIR = temp.path;
	const file = path.join(temp.path, "mcp-auth.json");
	const url = "https://example.test/mcp";
	const credentials = new McpOAuthCredentialStore();
	const store = credentials.forServer("fixture", url);
	expect(await store.load()).toBeUndefined();
	for (const content of ["[]", "null", '"private-secret"', "private-secret", "  "]) {
		await writeFile(file, content);
		expect(() => store.load()).toThrow(/mcp-auth\.json/);
		expect(() => store.save({ serverUrl: url })).toThrow(/mcp-auth\.json/);
		expect(() => credentials.remove("fixture", url)).toThrow(/mcp-auth\.json/);
		expect(await readFile(file, "utf8")).toBe(content);
	}
	const state = { serverUrl: url, tokens: { access_token: "fixture", token_type: "Bearer" } };
	await writeFile(file, JSON.stringify({ [url]: state }));
	expect(await store.load()).toEqual(state);
	expect(JSON.parse(await readFile(file, "utf8"))).not.toHaveProperty([url]);
	expect(credentials.tokens("fixture", url)).toEqual(state.tokens);
});
