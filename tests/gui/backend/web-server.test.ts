import { fileResourceUrl } from "../../../src/gui/shared/file-resource.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { readDialogs, readSnapshot } from "../../host/read-snapshot.ts";
import { WorkspaceModels } from "../../../src/harness/models/workspace-models.ts";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import WebSocket from "ws";
import { AppHost } from "../../../src/host/app-host.ts";
import { AppClient } from "../../../src/host/client.ts";
import { startWebServer } from "../../../src/gui/backend/web-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import type { GuiControl } from "../../../src/gui/shared/protocol/connection.ts";
import type { ClientEvent } from "../../../src/protocol/events.ts";
import type { FilePreview } from "../../../src/protocol/workspace.ts";
import { GuiReceiver, type GuiHandshake, type GuiDelivery } from "../../../src/gui/shared/protocol/sync.ts";
import { startTestSshd } from "../../helpers/sshd.ts";
import { dispatchCurrent } from "../../host/current-session.ts";
import { startModelServer, type ModelResponse } from "../../helpers/model-server.ts";

const temp = useTempDir("opi-web-boundary-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "OPI_NO_NOTIFICATIONS");
let gui: AppHost;
let local: AppClient;
let peer: Awaited<ReturnType<typeof connect>>;
let server: Awaited<ReturnType<typeof startWebServer>>;
let model: Awaited<ReturnType<typeof startModelServer>>;
const reply = vi.fn<() => ModelResponse | Promise<ModelResponse>>();

async function connect(url: string) {
	const events: (ClientEvent | GuiHandshake)[] = [];
	const ws = new WebSocket(`${url.replace("http", "ws")}/api/events?session=${readSnapshot(local).sessionId}`, { headers: { Origin: url } });
	const receiver = new GuiReceiver();
	ws.on("message", (value) => {
		const delivery = JSON.parse(value.toString()) as GuiDelivery;
		if (delivery.kind === "notification") events.push({ type: "notification", value: delivery.value });
		else {
			events.push(...delivery.events.map((event) => receiver.accept(event)));
			ws.send(JSON.stringify({ kind: "ack", id: delivery.id }));
		}
	});
	await once(ws, "open");
	const ready = await vi.waitUntil(() => events.find(event => event.type === "client"));
	return { ws, events, id: ready.id };
}

beforeEach(async () => {
	setTestHome(temp.path);
	const agent = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agent;
	process.env.PI_OFFLINE = "1";
	await mkdir(path.join(agent, "configs"), { recursive: true });
	await writeConfigs(agent, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "web-fixture", default_model: "test" },
		session: {},
	});
	reply.mockReset().mockReturnValue({ text: "任务已完成" });
	model = await startModelServer(reply);
	await writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: {
		"web-fixture": { api: "openai-completions", baseUrl: model.url, apiKey: "fixture", models: [{ id: "test", name: "test", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] },
	} }));
	await writeFile(path.join(agent, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	const cwd = path.join(temp.path, "workspace");
	await mkdir(cwd);
	gui = new AppHost();
	local = gui.createClient();
	await gui.start(cwd);
	await writeFile(path.join(temp.path, "index.html"), "<!doctype html><title>GUI fixture</title>");
	server = await startWebServer(gui, { host: "127.0.0.1", port: 0, assets: temp.path });
	peer = await connect(server.url);
});
afterEach(async () => { await server?.close(); await gui?.dispose(); await model?.close(); });
const headers = () => ({ Origin: server.url, "Content-Type": "application/json", "X-Opi-Client": peer.id });
const body = (value: unknown, sessionId: string | null = readSnapshot(local).sessionId) => JSON.stringify({ value, sessionId });

describe("WebUI 的真实 HTTP/WebSocket 边界", () => {
	it.each([
		["logo.svg", "image/svg+xml"], ["favicon.svg", "image/svg+xml"], ["favicon.ico", "image/x-icon"],
		["apple-touch-icon.png", "image/png"], ["site.webmanifest", "application/manifest+json"],
	])("按正确类型提供品牌资源 %s", async (filename, contentType) => {
		const source = new URL(`../../../src/gui/frontend/public/${filename}`, import.meta.url);
		await copyFile(source, path.join(temp.path, filename));
		const response = await fetch(`${server.url}/${filename}`);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(contentType);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(Buffer.from(await response.arrayBuffer())).toEqual(await readFile(source));
		const head = await fetch(`${server.url}/${filename}`, { method: "HEAD" });
		expect(head.status).toBe(200);
		expect(head.headers.get("content-type")).toBe(contentType);
		expect(await head.text()).toBe("");
	});

	it("仅按内容哈希长期缓存脚本和样式，按请求编码提供预压缩内容或原文", async () => {
		const assets = path.join(temp.path, "assets");
		await mkdir(assets);
		const script = "console.log('hello')";
		const compressed = gzipSync(script);
		const filename = "app-BKX_d-9v.js";
		await writeFile(path.join(assets, filename), script);
		await writeFile(path.join(assets, filename + ".gz"), compressed);
		const request = (encoding: string) => fetch(`${server.url}/assets/${filename}`, { headers: { "Accept-Encoding": encoding } });
		const response = await request("gzip, deflate, br");
		expect(response.headers.get("content-type")).toBe("text/javascript");
		expect(response.headers.get("content-encoding")).toBe("gzip");
		expect(response.headers.get("content-length")).toBe(String(compressed.length));
		expect(response.headers.get("vary")).toBe("Accept-Encoding");
		expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
		expect(await response.text()).toBe(script);

		const plain = await request("identity");
		expect(plain.headers.get("content-encoding")).toBeNull();
		expect(await plain.text()).toBe(script);
		expect((await request("br, identity;q=0")).status).toBe(406);
	});

	it.each(["local", ...(process.env.OPI_TEST_SSHD === "1" ? ["ssh"] : [])])("%s 文件资源绑定客户端，支持 Range，刷新复用地址且旧版本不可混读", async mode => {
		const sshd = mode === "ssh" ? await startTestSshd() : undefined;
		const cwd = sshd ? "ssh://fixture" + sshd.root : gui.workspaceRoot;
		if (sshd) {
			onTestFinished(sshd.dispose);
			const response = await fetch(server.url + "/api/action", {
				method: "POST", headers: headers(), body: body({ action: "workspace", path: cwd }),
			});
			expect(response.status).toBe(204);
		}
		const file = path.join(sshd?.root ?? cwd, "document.pdf");
		await copyFile("tests/harness/tools/files/fixtures/read/two-page.pdf", file);
		const preview = async () => {
			const response = await fetch(`${server.url}/api/query`, { method: "POST", headers: headers(), body: body({ query: "previewFile", cwd, path: "document.pdf" }, null) });
			expect(response.status).toBe(200);
			const result = await response.json() as FilePreview;
			if (result.content.kind !== "pdf") throw new Error("缺少 PDF 资源");
			return fileResourceUrl(result.content);
		};
		const source = await preview();
		expect(await preview()).toBe(source);
		const open = vi.spyOn(AppClient.prototype, "openFileResource");
		onTestFinished(() => open.mockRestore());
		const url = `${server.url}${source}`;
		expect((await fetch(`${server.url}/api/file`, { method: "POST" })).status).toBe(403);
		expect((await fetch(url, { method: "POST", headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
		expect((await fetch(`${server.url}/api/file?client=${peer.id}`, { method: "POST" })).status).toBe(405);
		expect((await fetch(url, { method: "POST" })).status).toBe(405);
		expect(open).not.toHaveBeenCalled();
		const head = await fetch(url, { method: "HEAD" });
		expect(head.status).toBe(200);
		expect(head.body).toBeNull();
		const range = await fetch(url, { headers: { Range: "bytes=0-7" } });
		expect(range.status).toBe(206);
		expect(range.headers.get("content-length")).toBe("8");
		expect(await range.text()).toMatch(/^%PDF-/);
		const wrongClient = new URL(source, server.url);
		wrongClient.searchParams.set("client", local.id);
		expect((await fetch(wrongClient)).status).toBe(403);
		expect((await fetch(url, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
		await writeFile(file, "%PDF-1.7\nchanged\n");
		expect((await fetch(url)).status).toBe(409);
		expect(await preview()).not.toBe(source);
		peer.ws.close(); await once(peer.ws, "close");
		await expect.poll(async () => (await fetch(url)).status).toBe(403);
	});

	it("允许未加密的局域网监听", async () => {
		const lan = await startWebServer(gui, { host: "0.0.0.0", port: 0, assets: temp.path });
		try {
			const url = lan.url.replace("0.0.0.0", "127.0.0.1");
			const client = await connect(url);
			expect((await fetch(url)).status).toBe(200);
			const response = await fetch(`${url}/api/query`, {
				method: "POST", headers: { ...headers(), Origin: url, "X-Opi-Client": client.id }, body: body({ query: "systemPrompt" }),
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toBe(await local.query({ query: "systemPrompt" }, readSnapshot(local).sessionId));
		} finally { await lan.close(); }
	});
	it("WebSocket 拒绝跨站连接", async () => {
		const ws = new WebSocket(`${server.url.replace("http", "ws")}/api/events`, { headers: { Origin: "https://evil.example" } });
		const [error] = await once(ws, "error");
		expect(error.message).toContain("403");
	});
	it("同源操作绑定连接与目标会话，拒绝跨站请求和静态目录穿越", async () => {
		const query = body({ query: "systemPrompt" });
		const denied = await fetch(`${server.url}/api/query`, { method: "POST", headers: { "Content-Type": "application/json" }, body: query });
		expect(denied.status).toBe(403);
		const crossSite = await fetch(`${server.url}/api/query`, { method: "POST", headers: { ...headers(), Origin: "https://evil.example" }, body: query });
		expect(crossSite.status).toBe(403);
		const accepted = await fetch(`${server.url}/api/query`, { method: "POST", headers: headers(), body: query });
		expect(accepted.status).toBe(200);
		expect(accepted.headers.get("cache-control")).toBe("no-store");
		expect(await accepted.json()).toBe(await local.query({ query: "systemPrompt" }, readSnapshot(local).sessionId));
		const missingSession = await fetch(`${server.url}/api/query`, { method: "POST", headers: headers(), body: body({ query: "systemPrompt" }, "missing") });
		expect(missingSession.status).toBe(400);
		const unbound = await fetch(`${server.url}/api/query`, { method: "POST", headers: { ...headers(), "X-Opi-Client": "missing" }, body: query });
		expect(unbound.status).toBe(400);
		const page = await fetch(server.url);
		expect(page.headers.get("cache-control")).toBe("no-store");
		expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
		expect(page.headers.get("referrer-policy")).toBe("no-referrer");
		expect((await fetch(`${server.url}/%2e%2e%2fpackage.json`)).status).toBe(403);
	});

	it("兑换动作通过同一次 HTTP 响应返回明确结果和用量快照", async () => {
		const token = `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account-test" } })).toString("base64url")}.signature`;
		const auth = vi.spyOn(WorkspaceModels.prototype, "getAuth").mockImplementation(async (provider) => provider === "openai-codex" ? { source: "OAuth", auth: { apiKey: token } } : undefined);
		const request = fetch;
		const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			const url = String(input);
			if (!url.startsWith("https://chatgpt.com/")) return request(input, init);
			if (url.endsWith("/consume")) return Response.json({ code: "nothing_to_reset" });
			if (url.endsWith("/usage")) return Response.json({ plan_type: "pro" });
			return Response.json({ available_count: 1, credits: [] });
		});
		try {
			const response = await request(`${server.url}/api/action`, { method: "POST", headers: headers(), body: body({ action: "consumeCodexCredit", creditId: "credit-1", requestId: "web-test" }) });
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ outcome: "nothing_to_reset", usage: { providers: [{ id: "openai-codex", kind: "plan" }] } });
			expect(upstream.mock.calls.filter(([input]) => String(input).endsWith("/consume"))).toHaveLength(1);
		} finally { auth.mockRestore(); upstream.mockRestore(); }
	});

	it("同文消息入队具有独立身份，增量同步和清空不改变旧快照", async () => {
		const pending = Promise.withResolvers<ModelResponse>();
		reply.mockReturnValueOnce(pending.promise);
		const queue = () => peer.events.findLast(event => event.type === "snapshot")?.value?.queue;
		const task = dispatchCurrent(local, { action: "prompt", text: "读取文件并写入结果", images: [], files: [], behavior: "followUp" });
		try {
			await expect.poll(() => model.requests.length).toBeGreaterThan(0);
			const initial = readSnapshot(local);
			await dispatchCurrent(local, { action: "prompt", text: "第一条引导", images: [], files: [], behavior: "steer" });
			const firstMessage = { id: expect.any(Number), text: "第一条引导" };
			await expect.poll(queue).toEqual({ steering: [firstMessage], followUp: [] });
			const first = readSnapshot(local);
			await dispatchCurrent(local, { action: "prompt", text: "第一条引导", images: [], files: [], behavior: "steer" });
			await dispatchCurrent(local, { action: "prompt", text: "跟进消息", images: [], files: [], behavior: "followUp" });
			const queued = { steering: [first.queue.steering[0], firstMessage], followUp: [{ id: expect.any(Number), text: "跟进消息" }] };
			await expect.poll(queue).toEqual(queued);
			const beforeClear = readSnapshot(local);
			expect(new Set(beforeClear.queue.steering.map(item => item.id)).size).toBe(2);
			await dispatchCurrent(local, { action: "clearQueue" });
			await expect.poll(queue).toEqual({ steering: [], followUp: [] });
			expect(initial.queue).toEqual({ steering: [], followUp: [] });
			expect(first.queue).toEqual({ steering: [firstMessage], followUp: [] });
			expect(beforeClear.queue).toEqual(queued);
		} finally {
			pending.resolve({ text: "完成" });
			await task;
		}
	});

	it("WebSocket 断开不取消凭据输入，重连可继续响应", async () => {
		const login = fetch(`${server.url}/api/action`, { method: "POST", headers: headers(), body: body({ action: "login", provider: "web-fixture", type: "api_key" }) });
		await expect.poll(() => peer.events.some((event) => event.type === "dialogs" && event.value.length === 1)).toBe(true);
		peer.ws.close();
		await once(peer.ws, "close");
		expect(readDialogs(local)).toHaveLength(1);
		peer = await connect(server.url);
		await expect.poll(() => peer.events.some(event => event.type === "dialogs" && event.value.length === 1)).toBe(true);
		const id = peer.events.findLast(event => event.type === "dialogs")?.value[0]?.id;
		const respond = () => fetch(`${server.url}/api/action`, { method: "POST", headers: headers(), body: body({ action: "dialog", id, value: null }) });
		expect((await respond()).status).toBe(204);
		expect((await login).status).toBe(204);
		expect((await respond()).status).toBe(400);
	});

	it("页面失焦后收到任务完成通知，重连不重放也不沿用旧焦点", async () => {
		delete process.env.OPI_NO_NOTIFICATIONS;
		const sessionId = readSnapshot(local).sessionId;
		const flush = () => { peer.ws.ping(); return once(peer.ws, "pong"); };
		const report = async (focused: boolean) => {
			peer.ws.send(JSON.stringify({ kind: "attention", value: { focused, destination: "web:browser" } } satisfies GuiControl));
			await flush();
		};
		const run = async () => {
			const response = await fetch(`${server.url}/api/action`, { method: "POST", headers: headers(),
				body: body({ action: "prompt", text: "检查任务", images: [], files: [], behavior: "followUp" }) });
			expect(response.status).toBe(204);
			await flush();
		};
		await report(true);
		await run();
		expect(peer.events.filter((event) => event.type === "notification")).toEqual([]);
		await report(false);
		await run();
		expect(peer.events.filter((event) => event.type === "notification")).toEqual([
			{ type: "notification", value: expect.objectContaining({ kind: "completed", sessionId, firstMessage: "检查任务" }) },
		]);
		await report(true);
		peer.ws.close();
		await once(peer.ws, "close");
		peer = await connect(server.url);
		expect(peer.events.filter((event) => event.type === "notification")).toEqual([]);
		await report(false);
		await run();
		expect(peer.events.filter((event) => event.type === "notification")).toHaveLength(1);
	});

	it("WebSocket 在切换面板后推送对应的报告", async () => {
		const send = (control: GuiControl) => peer.ws.send(JSON.stringify(control));
		send({ kind: "observe", visible: true, report: "sessionStats" });
		await expect.poll(() => peer.events.some(event => event.type === "sessionStats")).toBe(true);
		send({ kind: "observe", visible: true, report: "telemetry" });
		await expect.poll(() => peer.events.some(event => event.type === "telemetry")).toBe(true);
	});

	it("WebSocket 拒绝畸形关注消息", async () => {
		peer.ws.send(JSON.stringify({ kind: "attention", value: { sessionId: null, focused: "yes", destination: null } }));
		const [code] = await once(peer.ws, "close");
		expect(code).toBe(1008);
	});

	it("目录查询检查来源，并发请求各自返回对应目录而非广播", async () => {
		const root = path.join(temp.path, "directories");
		const project = path.join(root, "project");
		await mkdir(project, { recursive: true });
		const denied = await fetch(`${server.url}/api/query`, { method: "POST", headers: { "Content-Type": "application/json" }, body: body({ query: "directories", path: root }) });
		expect(denied.status).toBe(403);
		const responses = await Promise.all([root, project].map((path) => fetch(`${server.url}/api/query`, {
			method: "POST", headers: headers(), body: body({ query: "directories", path }),
		})));
		for (const response of responses) expect(response.status).toBe(200);
		expect(await Promise.all(responses.map((response) => response.json()))).toEqual([
			expect.objectContaining({ children: [{ name: "project", path: project }] }), expect.objectContaining({ children: [] }),
		]);
	});
	it.each([
		["action", { action: "prompt", text: "缺少必需参数" }],
		["query", { query: "directories", path: 42 }],
		["query", { query: "moduleConfig", id: "../../secret" }],
		["action", { action: "saveModuleConfig", id: "gui", original: "", content: "{}" }],
	])("%s 入口拒绝非法参数", async (endpoint, value) => {
		const response = await fetch(`${server.url}/api/${endpoint}`, { method: "POST", headers: headers(), body: body(value) });
		expect(response.status).toBe(400);
	});
	it("不支持的预热模式不写入配置", async () => {
		const file = path.join(temp.path, "agent", "configs/session.jsonc");
		const before = await readFile(file, "utf8");
		const response = await fetch(`${server.url}/api/action`, { method: "POST", headers: headers(),
			body: body({ action: "settings", changes: { cache_warming: "unsupported" } }) });
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("无效 GUI 操作参数");
		expect(await readFile(file, "utf8")).toBe(before);
	});
	it("不接受省略目标会话的旧请求", async () => {
		const response = await fetch(`${server.url}/api/action`, { method: "POST", headers: headers(), body: JSON.stringify({ action: "abort" }) });
		expect(response.status).toBe(400);
	});
});
