import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import type { ChildTask } from "./protocol.ts";
import type { GatePrompt } from "../../approval/review/dialog-types.ts";
import type { ApprovalAnswer } from "../../approval/runtime/interaction.ts";

export type AskSubagentApproval = (prompt: GatePrompt, signal: AbortSignal) => Promise<ApprovalAnswer>;
const endpointKey = "OPI_SUBAGENT_CHANNEL";

/** 子进程和 Desktop 工作进程均在宿主机运行。通道只在单次任务期间接受该进程的请求。 */
export async function openChildChannel(task: ChildTask, ask: AskSubagentApproval, signal: AbortSignal, pause: AbortSignal) {
	const key = randomUUID();
	const server = createServer(async (req, res) => {
		if (req.headers.authorization !== key) { res.writeHead(403).end(); return; }
		if (req.url === "/pause") {
			const notify = () => res.end("true");
			if (pause.aborted) notify();
			else pause.addEventListener("abort", notify, { once: true });
			res.once("close", () => pause.removeEventListener("abort", notify));
			return;
		}
		if (req.method === "GET") { res.end(JSON.stringify(pause.aborted ? null : task)); return; }
		if (req.method !== "POST") { res.writeHead(403).end(); return; }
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

export type ParentApproval = (prompt: GatePrompt, signal?: AbortSignal) => Promise<ApprovalAnswer>;

/** 启动时取走通道凭据，不把它传给子代理运行的命令。 */
export async function takeChildTask(env: NodeJS.ProcessEnv, signal: AbortSignal) {
	const endpoint = env[endpointKey];
	if (!endpoint) throw new Error("Missing subagent channel");
	delete env[endpointKey];
	const [port, key] = endpoint.split(":");
	async function exchange(path: string, signal?: AbortSignal, prompt?: GatePrompt) {
		const response = await new Promise<IncomingMessage>((resolve, reject) => {
			const req = request({ host: "127.0.0.1", port: Number(port), path, method: prompt ? "POST" : "GET", headers: { authorization: key }, signal }, resolve);
			req.once("error", reject);
			req.end(JSON.stringify(prompt));
		});
		if (response.statusCode !== 200) { response.resume(); throw new Error("Subagent channel request failed"); }
		return json(response);
	}
	const task = await exchange("/", signal) as ChildTask | null;
	if (!task) return;
	const approve = async (prompt: GatePrompt, signal?: AbortSignal) => await exchange("/", signal, prompt) as ApprovalAnswer;
	return { task, approve, waitForPause: () => exchange("/pause", signal) };
}
