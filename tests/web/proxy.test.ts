import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import { startModelServer } from "../helpers/model-server.ts";

async function listen(server: ReturnType<typeof createServer>) {
	onTestFinished(() => { server.closeAllConnections(); return server[Symbol.asyncDispose](); });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("缺少监听端口");
	return `http://127.0.0.1:${address.port}`;
}

it.each(["node", "bun"])("Web 在 %s 按协议选择模型代理，超时、断流和取消后仍能通过 NO_PROXY 直连", async runtime => {
	const tunnels: string[] = [];
	const https = createServer();
	https.on("connect", (request, socket) => {
		tunnels.push(request.url ?? "");
		socket.destroy();
	});
	const requests: string[] = [];
	const http = createServer((request, response) => {
		request.resume();
		const url = request.url ?? "";
		requests.push(url);
		if (url.includes("/timeout/")) return;
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"first"},"finish_reason":null}]}\n\n');
		// 子进程收到首段文本后才写入 stdout，此时断流才能验证部分回复是否保留。
		if (url.includes("/drop/")) run.child.stdout?.once("data", () => response.destroy());
	});
	const local = await startModelServer(() => ({ text: "done" }));
	onTestFinished(local.close);
	const env = { ...process.env };
	for (const key of ["http_proxy", "https_proxy", "no_proxy", "NODE_USE_ENV_PROXY"]) delete env[key];
	const run = promisify(execFile)(runtime, ["tests/web/model-requests.ts", local.url], {
		env: { ...env, HTTP_PROXY: await listen(http), HTTPS_PROXY: await listen(https), NO_PROXY: "127.0.0.1" }, timeout: 10000,
	});
	const { stdout } = await run;
	expect(stdout).toBe("first");
	expect(tunnels).toContain("model.invalid:443");
	expect(requests).toEqual(["timeout", "drop", "cancel"].map(path => `http://model.invalid/${path}/chat/completions`));
	expect(local.requests).toHaveLength(1);
});
