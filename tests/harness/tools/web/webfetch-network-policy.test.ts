import type { LookupAddress } from "node:dns";
import dnsPromises from "node:dns/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type Server } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { preflightWebFetch } from "../../../../src/harness/tools/web/fetch/approval-preflight.ts";
import { approved, listen, useWebTools } from "./tool-fixture.ts";

const { configure, execute } = useWebTools();
const resolver: { lookup(hostname: string, options: { all: true }): Promise<LookupAddress[]> } = dnsPromises;
const publicAddress = { address: "8.8.8.8", family: 4 };
const loopback = { address: "127.0.0.1", family: 4 };

afterEach(() => vi.restoreAllMocks());

async function httpProxy(redirect?: string) {
	const requests: Array<{ url: string | undefined; host: string | undefined }> = [];
	const port = await listen(createHttpServer((request, response) => {
		requests.push({ url: request.url, host: request.headers.host });
		if (redirect && requests.length === 1) response.writeHead(302, { location: redirect });
		response.end("proxied");
	}));
	await configure({ network: { proxy: { enabled: true, http_proxy: `http://127.0.0.1:${port}` } } });
	return requests;
}

describe("webfetch 审批与连接", () => {
	it.each([
		["invalid?token=test-secret", "INVALID_URL"], ["https://demo:test-secret@example.com/", "INVALID_URL"],
		["file:///etc/passwd", "INVALID_URL"], ["http://dev.localhost./", "BLOCKED_ADDRESS"],
		["http://[::1]/", "BLOCKED_ADDRESS"],
	] as const)("拒绝非法或未授权的目标，不发送请求：%s", async (url, code) => {
		const requests = await httpProxy();
		const result = await execute("webfetch", { url });
		expect(result.isError).toBe(true);
		expect(result.details).toMatchObject({ error: { code } });
		if (code === "INVALID_URL") expect(result.details).not.toHaveProperty("requested_url");
		expect(JSON.stringify(result)).not.toContain("test-secret");
		expect(requests).toEqual([]);
	});

	it.each([
		["127.42.0.1", "loopback"], ["[::1]", "loopback"], ["0.0.0.0", "private"], ["169.254.169.254", "private"],
		["[fc00::1]", "private"], ["[::ffff:192.168.1.1]", "private"], ["[2606:4700:4700::1111]", "public"],
	])("预检字面地址 %s 为 %s", async (host, scope) => {
		await expect(preflightWebFetch({ url: `http://${host}/` })).resolves.toMatchObject({ target: { scope } });
	});

	it("仅将全部解析到回环的 localhost 名称归入 loopback", async () => {
		const lookup = vi.spyOn(resolver, "lookup").mockResolvedValue([{ address: "::1", family: 6 }, loopback]);
		for (const host of ["localhost", "dev.localhost."]) {
			expect(await preflightWebFetch({ url: `http://${host}/` })).toMatchObject({ target: { scope: "loopback" } });
		}
		expect(await preflightWebFetch({ url: "http://service.test/" })).toMatchObject({ target: { scope: "private" } });
		lookup.mockResolvedValue([loopback, { address: "10.0.0.1", family: 4 }]);
		expect(await preflightWebFetch({ url: "http://localhost/" })).toMatchObject({ target: { scope: "private" } });
	});

	it("直连私网域名使用预检固定的地址，不重新解析", async () => {
		const port = await listen(createHttpServer((_request, response) => response.end("approved private")));
		const lookup = vi.spyOn(resolver, "lookup").mockResolvedValueOnce([loopback]).mockRejectedValue(new Error("DNS changed"));
		const params = await approved(`http://private.test:${port}/`);
		const result = await execute("webfetch", params);
		expect(result.content[0]?.text).toContain("approved private");
		expect(lookup).toHaveBeenCalledOnce();
	});

	it("私网域名获批地址变更时，代理不能复用旧地址的连接", async () => {
		const requests = await httpProxy();
		const lookup = vi.spyOn(resolver, "lookup").mockRejectedValue(new Error("unexpected lookup"));
		for (const address of ["10.0.0.1", "10.0.0.2"]) {
			lookup.mockResolvedValueOnce([{ address, family: 4 }]);
			const params = await approved("http://internal.test/path");
			expect((await execute("webfetch", params)).isError).toBe(false);
		}
		expect(requests.map(request => request.url)).toEqual(["http://10.0.0.1/path", "http://10.0.0.2/path"]);
	});

	it("代理只接受 DNS 返回的 fake-IP，不放行字面地址", async () => {
		const requests = await httpProxy();
		vi.spyOn(resolver, "lookup").mockResolvedValue([{ address: "198.18.2.86", family: 4 }]);
		expect((await execute("webfetch", { url: "http://198.18.2.86/" })).details).toMatchObject({ error: { code: "BLOCKED_ADDRESS" } });
		expect((await execute("webfetch", { url: "http://target.example/path?q=1" })).isError).toBe(false);
		expect(requests).toEqual([{ url: "http://198.18.2.86/path?q=1", host: "target.example" }]);
	});

	it("代理凭据变更后使用新认证，工具结果不包含代理密码", async () => {
		const auth: Array<string | undefined> = [];
		const port = await listen(createHttpServer((request, response) => {
			auth.push(request.headers["proxy-authorization"]);
			response.end("proxied");
		}));
		for (const password of ["old-secret", "updated-secret"]) {
			await configure({ network: { proxy: { enabled: true, http_proxy: `http://user:${password}@127.0.0.1:${port}` } } });
			const result = await execute("webfetch", { url: "http://8.8.8.8/" });
			expect(result.isError).toBe(false);
			expect(JSON.stringify(result)).not.toContain(password);
			expect(auth.at(-1)).toBe(`Basic ${Buffer.from(`user:${password}`).toString("base64")}`);
		}
	});

	it("HTTP 代理直接承载公网 IPv6 字面量目标，不执行 DNS 查询", async () => {
		const requests = await httpProxy();
		const lookup = vi.spyOn(resolver, "lookup").mockRejectedValue(new Error("unexpected lookup"));
		const url = "http://[2606:4700:4700::1111]/path";
		expect((await execute("webfetch", { url })).isError).toBe(false);
		expect(requests).toHaveLength(1);
		expect(lookup).not.toHaveBeenCalled();
	});

	it("HTTPS 目标优先使用 https_proxy，并在 CONNECT 前校验目标 DNS", async () => {
		const httpConnects: string[] = [];
		const httpsConnects: string[] = [];
		const [httpPort, httpsPort] = await Promise.all([rejectingConnectProxy(httpConnects), rejectingConnectProxy(httpsConnects)]);
		vi.spyOn(resolver, "lookup").mockResolvedValue([publicAddress]);
		await configure({ network: { proxy: {
			enabled: true, http_proxy: `http://127.0.0.1:${httpPort}`, https_proxy: `http://127.0.0.1:${httpsPort}`,
		} } });
		expect((await execute("webfetch", { url: "https://secure.example/data" })).isError).toBe(true);
		expect(httpConnects).toEqual([]);
		expect(httpsConnects).toEqual(["8.8.8.8:443"]);
	});

	it("私网域名跨端口跳转不继承授权，混合 DNS 结果整体拦截", async () => {
		const url = "http://private.example:8081/";
		const requests = await httpProxy(url);
		const privateAddress = { address: "10.0.0.1", family: 4 };
		vi.spyOn(resolver, "lookup").mockResolvedValueOnce([privateAddress]).mockResolvedValue([publicAddress, privateAddress]);
		const params = await approved("http://private.example/");
		const result = await execute("webfetch", params);
		expect(result.details).toMatchObject({ status: "failed", final_url: url, redirect_count: 1 });
		expect(requests.map(request => request.url)).toEqual(["http://10.0.0.1/"]);
		expect(await preflightWebFetch({ url })).toMatchObject({ target: { scope: "private", addresses: ["8.8.8.8", "10.0.0.1"] } });
	});

	it("SOCKS5 代理接收安全解析后的目标，并承载 HTTP 请求", async () => {
		const targets: string[] = [];
		const requests: string[] = [];
		const port = await listen(createSocks5Server(targets, requests));
		vi.spyOn(resolver, "lookup").mockResolvedValue([publicAddress]);
		await configure({ network: { proxy: { enabled: true, socks5_proxy: `socks5://127.0.0.1:${port}` } } });
		using _warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
		const result = await execute("webfetch", { url: "http://socks.example/resource" });
		expect(result.content[0]?.text).toContain("through socks");
		expect(targets).toEqual(["8.8.8.8:80"]);
		expect(requests[0]).toContain("get /resource http/1.1");
		expect(requests[0]).toContain("host: socks.example");
	});
});

function rejectingConnectProxy(connects: string[]) {
	const server = createHttpServer();
	server.on("connect", (request, socket) => {
		connects.push(request.url ?? "");
		socket.on("error", () => undefined);
		socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
	});
	return listen(server);
}

function createSocks5Server(targets: string[], requests: string[]): Server {
	return createNetServer((socket) => {
		let stage: "greeting" | "connect" | "request" | "done" = "greeting";
		let pending = Buffer.alloc(0);
		socket.on("error", () => undefined);
		socket.on("data", (chunk) => {
			pending = Buffer.concat([pending, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
			while (stage !== "done") {
				if (stage === "greeting") {
					const methodCount = pending[1];
					if (methodCount === undefined || pending.length < methodCount + 2) return;
					pending = pending.subarray(methodCount + 2);
					stage = "connect";
					socket.write(Buffer.from([5, 0]));
					continue;
				}
				if (stage === "connect") {
					if (pending.length < 10) return;
					if (pending[0] !== 5 || pending[1] !== 1 || pending[3] !== 1) {
						socket.destroy(new Error("unexpected SOCKS5 connect request"));
						return;
					}
					const address = [...pending.subarray(4, 8)].join(".");
					const port = pending.readUInt16BE(8);
					targets.push(`${address}:${port}`);
					pending = pending.subarray(10);
					stage = "request";
					socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
					continue;
				}
				const headerEnd = pending.indexOf("\r\n\r\n");
				if (headerEnd === -1) return;
				requests.push(pending.subarray(0, headerEnd + 4).toString("utf8").toLowerCase());
				stage = "done";
				const body = "through socks";
				socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
			}
		});
	});
}
