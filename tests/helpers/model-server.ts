import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export interface ModelRequest {
	model: string;
	messages: Array<{ role: string; content: unknown; tool_call_id?: string }>;
	tools?: Array<{ function: { name: string; description?: string; parameters?: unknown } }>;
}

interface ModelToolCall { tool: string; args: Record<string, unknown>; id?: string }
export type ModelResponse = { disconnect: true } | ({ text: string } | ModelToolCall | { calls: ModelToolCall[] }) & {
	text?: string;
	finish?: "length" | "content_filter";
	thinking?: string;
	chunks?: string[];
	intervalMs?: number;
	usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
};

/** 模拟模型 HTTP 边界，Provider、工具和会话全部走正式实现。 */
export async function startModelServer(respond: (request: ModelRequest, headers: IncomingHttpHeaders) => ModelResponse | Promise<ModelResponse>) {
	const requests: ModelRequest[] = [];
	const server = createServer(async (request, response) => {
		try {
			if (request.method !== "POST" || !["/v1/chat/completions", "/v1/responses"].includes(request.url ?? "")) {
				response.writeHead(404).end();
				return;
			}
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ModelRequest;
			const requestNumber = requests.push(body);
			const reply = await respond(body, request.headers);
			if ("disconnect" in reply) {
				response.destroy();
				return;
			}
			if (request.url === "/v1/responses" && "text" in reply) {
				const item = { type: "message", id: "msg-fixture", role: "assistant", content: [{ type: "output_text", text: reply.text }] };
				response.writeHead(200, { "content-type": "text/event-stream" });
				for (const event of [
					{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
					{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: reply.text },
					{ type: "response.output_item.done", output_index: 0, item },
					{ type: "response.completed", response: { status: "completed", output: [item], usage: { input_tokens: reply.usage?.prompt_tokens, output_tokens: reply.usage?.completion_tokens, total_tokens: reply.usage?.total_tokens } } },
				]) response.write(`data: ${JSON.stringify(event)}\n\n`);
				response.end();
				return;
			}
			const calls = "calls" in reply ? reply.calls : "tool" in reply ? [reply] : [];
			const tool_calls = calls.map(({ tool, args, id }, index) => ({
				index, id: id ?? `call-${requestNumber}${index ? `-${index}` : ""}`, type: "function", function: { name: tool, arguments: JSON.stringify(args) },
			}));
			const delta = { role: "assistant", content: reply.text, ...(calls.length && { tool_calls }) };
			const finish_reason = reply.finish ?? (calls.length ? "tool_calls" : "stop");
			response.writeHead(200, { "content-type": "text/event-stream" });
			if (reply.thinking) response.write(`data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: reply.thinking }, finish_reason: null }] })}\n\n`);
			const deltas = reply.chunks ? reply.chunks.map((content) => ({ role: "assistant", content })) : [delta];
			for (const value of deltas) {
				if (response.destroyed) break;
				response.write(`data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: value, finish_reason: null }] })}\n\n`);
				if (reply.intervalMs) await delay(reply.intervalMs);
			}
			response.write(`data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: {}, finish_reason }], usage: reply.usage })}\n\n`);
			response.end("data: [DONE]\n\n");
		} catch (error) {
			response.writeHead(500).end(String(error));
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${address.port}/v1`,
		requests,
		close: () => new Promise<void>((resolve, reject) => {
			server.closeAllConnections();
			server.close((error) => error ? reject(error) : resolve());
		}),
	};
}
