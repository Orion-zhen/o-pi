import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import type { GatePrompt } from "../approval/dialog-types.ts";
import type { ApprovalAnswer } from "../approval/runtime/interaction.ts";

export type AskSubagentApproval = (prompt: GatePrompt, signal: AbortSignal) => Promise<ApprovalAnswer>;
const endpointKey = "OPI_SUBAGENT_APPROVAL";

/** 子进程和 Desktop 工作进程均在宿主机运行。通道只在单次交互任务期间接受该进程的请求。 */
export async function openApprovalChannel(ask: AskSubagentApproval, signal: AbortSignal) {
	const key = randomUUID();
	const server = createServer(async (req, res) => {
		if (req.method !== "POST" || req.headers.authorization !== key) { res.writeHead(403).end(); return; }
		const closed = new AbortController();
		res.once("close", () => closed.abort());
		const pending = AbortSignal.any([closed.signal, signal]);
		try {
			const prompt = await json(req) as GatePrompt;
			pending.throwIfAborted();
			res.end(JSON.stringify(await ask(prompt, pending)));
		} catch {
			res.writeHead(500).end();
		}
	});
	const listening = once(server, "listening");
	server.listen(0, "127.0.0.1");
	await listening;
	return {
		env: { [endpointKey]: `${(server.address() as AddressInfo).port}:${key}` },
		async [Symbol.asyncDispose]() {
			const closed = new Promise<void>(resolve => server.close(() => resolve()));
			server.closeAllConnections();
			await closed;
		},
	};
}

/** 启动时取走通道凭据，不把它传给子代理运行的命令。 */
export function takeParentApprovalChannel() {
	const endpoint = process.env[endpointKey];
	if (!endpoint) return;
	delete process.env[endpointKey];
	const [port, key] = endpoint.split(":");
	return async (prompt: GatePrompt, signal?: AbortSignal): Promise<ApprovalAnswer> => {
		const response = await new Promise<IncomingMessage>((resolve, reject) => {
			const req = request({ host: "127.0.0.1", port: Number(port), method: "POST", headers: { authorization: key }, signal }, resolve);
			req.once("error", reject);
			req.end(JSON.stringify(prompt));
		});
		if (response.statusCode !== 200) { response.resume(); throw new Error("Subagent approval request failed"); }
		return await json(response) as ApprovalAnswer;
	};
}
