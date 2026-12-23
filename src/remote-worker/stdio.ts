import { once } from "node:events";
import { createInterface } from "node:readline";
import type { RequestFrame, ResponseFrame } from "../harness/workspace/remote/protocol.ts";
import { errorFrame, respond } from "./reply.ts";
import { openWorkspace } from "./server.ts";

// 校验帧和连接控制消息。业务参数由同版本的宿主按共享协议生成。
function parseFrame(line: string): RequestFrame {
	const frame: unknown = JSON.parse(line);
	if (!Array.isArray(frame)) throw new Error("Invalid worker frame");
	const [id, op, arg]: unknown[] = frame;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || typeof op !== "string") throw new Error("Invalid worker frame");
	if (op === "open-workspace" && (frame.length !== 3 || typeof arg !== "string")) throw new Error("Invalid workspace handshake");
	if (op === "cancel" && frame.length !== 2) throw new Error("Invalid worker cancellation");
	return frame as RequestFrame;
}

export async function serve() {
	const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
	const shutdown = new AbortController();
	let workspace: ReturnType<typeof openWorkspace> | undefined;
	const jobs = new Map<number, { controller: AbortController; done: Promise<void> }>();
	function cancel(controller: AbortController) {
		controller.abort(Object.assign(new Error("aborted"), { code: "ABORT_ERR" }));
	}
	function stop(code: number) {
		if (shutdown.signal.aborted) return;
		shutdown.abort();
		// 等取消中的原子替换清理临时文件，但不无限等待外部语言服务器。
		const deadline = setTimeout(() => process.exit(code), 4000);
		try {
			for (const { controller } of jobs.values()) cancel(controller);
			workspace?.dispose();
		} finally {
			void Promise.allSettled(Array.from(jobs.values(), job => job.done)).then(() => {
				clearTimeout(deadline);
				process.exit(code);
			});
		}
	}
	const failed = () => stop(1);
	process.once("SIGHUP", failed);
	process.once("SIGTERM", failed);
	process.stdout.on("error", failed);

	async function send(...frame: ResponseFrame) {
		if (shutdown.signal.aborted) return;
		const line = JSON.stringify(frame) + "\n";
		try {
			if (!process.stdout.write(line)) await once(process.stdout, "drain", { signal: shutdown.signal });
		} catch { failed(); }
	}

	try {
		const first = await lines.next();
		if (first.done || shutdown.signal.aborted) return;
		const [handshakeId, op, path] = parseFrame(first.value);
		if (op !== "open-workspace") throw new Error("Expected workspace handshake");
		try { workspace = openWorkspace(path); }
		catch (error) {
			await send(...errorFrame(handshakeId, error));
			await new Promise<void>(resolve => process.stdout.end(resolve));
			return;
		}
		const { handle, info } = workspace;
		await send(handshakeId, "ok", info);
		for await (const line of lines) {
			if (shutdown.signal.aborted) break;
			const [id, ...request] = parseFrame(line);
			if (request[0] === "open-workspace") throw new Error("Unexpected request after workspace handshake");
			if (request[0] === "cancel") {
				const job = jobs.get(id);
				if (job) cancel(job.controller);
				continue;
			}
			if (jobs.has(id)) throw new Error("Duplicate worker request ID");
			const controller = new AbortController();
			const done = respond(id, send, reply => handle(request, controller.signal, reply))
				.catch(failed).finally(() => { jobs.delete(id); });
			jobs.set(id, { controller, done });
		}
	} catch (error) {
		console.error(error);
		stop(1);
	} finally { stop(0); }
}
