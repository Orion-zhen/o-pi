import { createServer } from "node:http";
import type { Socket } from "node:net";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { ModelRequest, ModelResponse } from "../../../../../helpers/model-server.ts";

export async function prepareRichTools(agentDir: string) {
	const server = createServer((request, response) => {
		if (new URL(request.url ?? "/", "http://fixture").pathname === "/search") {
			response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ grounding: { generic: [
				{ title: "React 文档", url: "https://react.dev/learn", snippets: ["React 组件与状态管理文档，了解如何组织交互界面。"] },
				{ title: "聊天界面设计", url: "https://example.com/design", snippets: ["展示工具活动与最终回复，保持流式进度清晰可读。"] },
			] } }));
		} else {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><title>聊天界面设计</title></head><body><article><h1>聊天界面设计</h1><p>让用户专注于最终回复。</p>${"<p>模型执行任务时展示真实进度，完成后折叠处理过程。工具调用和结果在同一个位置更新，保留手动展开的状态。</p>".repeat(18)}<iframe src="https://example.com/embed"></iframe></article></body></html>`);
		}
	});
	const sockets = new Set<Socket>();
	server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
	server.on("connect", (_request, socket, head) => {
		socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		if (head.length > 0) socket.unshift(head);
		server.emit("connection", socket);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("缺少网页服务端口");
	const url = `http://127.0.0.1:${address.port}`;
	await writeFile(path.join(agentDir, "configs", "web-tools.jsonc"), JSON.stringify({
		network: { proxy: { enabled: true, http_proxy: url } },
		websearch: {
			brave_api: { enabled: true, endpoint: "http://search.example/search", api_key: "local-fixture" },
			exa_api: { enabled: false }, exa_mcp: { enabled: false }, tavily: { enabled: false },
			tinyfish: { enabled: false }, anysearch: { enabled: false },
		},
		webfetch: { media: { mode: "off" } },
	}));
	const respond = (request: ModelRequest): ModelResponse | undefined => {
		const userIndex = request.messages.findLastIndex((message) => message.role === "user");
		if (!JSON.stringify(request.messages[userIndex]?.content)?.includes("查找并阅读聊天界面设计参考")) return undefined;
		const tools = request.messages.slice(userIndex + 1).filter((message) => message.role === "tool").length;
		if (tools === 0) return { text: "先查找设计参考。", tool: "websearch", args: { query: "React 聊天界面设计", limit: 2 } };
		if (tools === 1) return { tool: "webfetch", args: { url: `${url}/article`, limit: 500 } };
		return { text: "聊天界面应让用户专注于最终回复。" };
	};
	return { respond, close: () => new Promise<void>((resolve, reject) => { for (const socket of sockets) socket.destroy(); server.close((error) => error ? reject(error) : resolve()); }) };
}
