import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { json } from "node:stream/consumers";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import path from "node:path";
import { WebSocketServer } from "ws";
import type { AppHost } from "../../host/app-host.ts";
import type { AppClient } from "../../host/client.ts";
import { handleGuiRequest } from "./request.ts";
import { controlSchema } from "../shared/protocol/connection.ts";
import { WEB_SERVER_RESTARTED } from "../shared/protocol/sync.ts";
import { connectGuiClient } from "./channel.ts";
import { compile } from "@earendil-works/pi-schema";
import { fileResourceResponse, isFileMethod } from "./workspace/file-resource.ts";
import { assetEncodings, hashedAsset, readAsset } from "./web-assets.ts";
import { pipeline } from "node:stream/promises";

const validateControl = compile(controlSchema).check;
const MAX_BUFFERED_AMOUNT = 16 * 1024 * 1024;
const CSP =
	"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

const assetTypes: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".wasm": "application/wasm",
	".css": "text/css",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".webmanifest": "application/manifest+json",
};

export async function startWebServer(
	gui: AppHost,
	options: { host: string; port: number; assets: string; tls?: { cert: Buffer; key: Buffer } },
) {
	const serverId = randomUUID();
	const clients = new Map<string, AppClient>();
	const protocol = options.tls ? "https" : "http";
	function sameOrigin(request: IncomingMessage): boolean {
		return request.headers.origin === `${protocol}://${request.headers.host}`;
	}
	const handle = async (request: IncomingMessage, response: ServerResponse) => {
		response.setHeader("Content-Security-Policy", CSP);
		response.setHeader("X-Content-Type-Options", "nosniff");
		response.setHeader("Referrer-Policy", "no-referrer");
		response.setHeader("Cache-Control", "no-store");
		try {
			const url = new URL(request.url ?? "/", `${protocol}://localhost`);
			if (url.pathname === "/health" && request.method === "GET") return response.end("ok");
			if ((url.pathname === "/api/action" || url.pathname === "/api/query") && request.method === "POST") {
				if (!sameOrigin(request)) return response.writeHead(403).end("Forbidden");
				if (request.headers["content-type"] !== "application/json") return response.writeHead(415).end("Expected application/json");
				const body = await json(request);
				const id = request.headers["x-opi-client"];
				const client = typeof id === "string" ? clients.get(id) : undefined;
				if (!client) throw new Error("客户端连接已失效，请重连。");
				const kind = url.pathname === "/api/query" ? "query" : "action";
				const result = await handleGuiRequest(client, kind, body);
				if (result === undefined && kind === "action") return response.writeHead(204).end();
				return response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(result));
			}
			if (url.pathname === "/api/file") {
				const client = clients.get(url.searchParams.get("client") ?? "");
				if (!client || request.headers["sec-fetch-site"] === "cross-site") return response.writeHead(403).end();
				if (!isFileMethod(request.method)) return response.writeHead(405).end();
				const token = url.searchParams.get("token") ?? "";
				const controller = new AbortController();
				const abort = () => controller.abort();
				response.once("close", abort);
				try {
					const resource = await client.openFileResource(token, controller.signal);
					const headers = new Headers();
					if (request.headers.range) headers.set("range", request.headers.range);
					const result = await fileResourceResponse(resource, new Request(url, { method: request.method, headers, signal: controller.signal }),
						(position, length, signal) => client.readResourceBlock(token, position, length, signal));
					result.headers.forEach((value, key) => response.setHeader(key, value));
					response.writeHead(result.status);
					if (result.body) await pipeline(result.body, response);
					else response.end();
				} finally { response.off("close", abort); }
				return;
			}
			if (url.pathname.startsWith("/api/")) return response.writeHead(404).end();
			if (!isFileMethod(request.method)) return response.writeHead(405).end();
			const relative = decodeURIComponent(url.pathname).slice(1) || "index.html";
			const target = path.resolve(options.assets, relative);
			const check = path.relative(options.assets, target);
			if (check.startsWith("..") || path.isAbsolute(check)) return response.writeHead(403).end();
			const immutable = hashedAsset.test(relative);
			const head = request.method === "HEAD";
			const { preferGzip, allowIdentity } = assetEncodings(request.headers["accept-encoding"]);
			const gzip = immutable && preferGzip ? await readAsset(target + ".gz", head) : undefined;
			const asset = gzip ?? await readAsset(target, head || !allowIdentity);
			if (!asset) return response.writeHead(404).end();
			if (!gzip && !allowIdentity) return response.writeHead(406, { Vary: "Accept-Encoding" }).end();
			if (immutable) {
				response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
				response.setHeader("Vary", "Accept-Encoding");
			}
			if (gzip) response.setHeader("Content-Encoding", "gzip");
			response.setHeader("Content-Length", asset.size);
			response.setHeader("Content-Type", assetTypes[path.extname(target)] ?? "application/octet-stream");
			response.end(asset.data);
		} catch (error) {
			if (response.headersSent || response.destroyed) return response.destroy();
			response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end(error instanceof Error ? error.message : String(error));
		}
	};
	const server = options.tls ? createHttpsServer(options.tls, handle) : createServer(handle);
	const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
	server.on("upgrade", (request, socket, head) => {
		const url = new URL(request.url ?? "/", `${protocol}://localhost`);
		if (url.pathname !== "/api/events" || !sameOrigin(request)) {
			socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
			return;
		}
		sockets.handleUpgrade(request, socket, head, (ws) => {
			const previous = url.searchParams.get("server");
			if (previous !== null && previous !== serverId) return ws.close(WEB_SERVER_RESTARTED);
			const client = gui.createClient(url.searchParams.get("session") ?? undefined);
			clients.set(client.id, client);
			const connection = connectGuiClient(client, (delivery) => {
				if (ws.readyState !== ws.OPEN) return;
				if (ws.bufferedAmount > MAX_BUFFERED_AMOUNT) return ws.close(1013, "Client too slow");
				ws.send(JSON.stringify(delivery));
			}, serverId);
			ws.on("message", (data) => {
				try {
					const value: unknown = JSON.parse(data.toString());
					if (!validateControl(value)) throw new Error("Invalid control message");
					if (value.kind === "ack") return connection.acknowledge(value.id);
					if (value.kind === "attention") return connection.attend(value.value);
					const { kind, ...state } = value;
					void client.dispatch({ action: kind, ...state }, null).catch(error => client.reportError(error));
				} catch { ws.close(1008, "Invalid control message"); }
			});
			ws.on("error", () => ws.terminate());
			ws.on("close", () => { client.close(); clients.delete(client.id); });
		});
	});
	const listening = once(server, "listening");
	server.listen(options.port, options.host);
	await listening;
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("未能获取监听端口。");
	const hostname = options.host.includes(":") ? `[${options.host}]` : options.host;
	return {
		url: `${protocol}://${hostname}:${address.port}`,
		async close() {
			for (const socket of sockets.clients) socket.terminate();
			sockets.close();
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
		},
	};
}
