import { once } from "node:events";
import type { Request, ResponseFrame, Value, WorkspaceInfo } from "../harness/remote-workspaces/protocol.ts";
import { errorFrame, respond, type Reply } from "./reply.ts";

export interface BoundWorkspace {
	info: WorkspaceInfo;
	handle(request: Request, signal: AbortSignal, reply: Reply): Promise<Value | void>;
	dispose(): void;
}

function parseFrame(line: string): [number, string, ...unknown[]] {
	const frame: unknown = JSON.parse(line);
	if (!Array.isArray(frame)) throw new Error("Invalid worker frame");
	const [id, op, ...args]: unknown[] = frame;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || typeof op !== "string") throw new Error("Invalid worker frame");
	return [id, op, ...args];
}

export async function serve(lines: AsyncIterableIterator<string>, openWorkspace: (input: string) => BoundWorkspace) {
	const shutdown = new AbortController();
	let workspace: BoundWorkspace | undefined;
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
		const [handshakeId, op, ...args] = parseFrame(first.value);
		if (op !== "open-workspace") throw new Error("Expected workspace handshake");
		if (args.length !== 1 || typeof args[0] !== "string") throw new Error("Invalid workspace handshake");
		try { workspace = openWorkspace(args[0]); }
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
				if (request.length !== 1) throw new Error("Invalid worker cancellation");
				const job = jobs.get(id);
				if (job) cancel(job.controller);
				continue;
			}
			if (jobs.has(id)) throw new Error("Duplicate worker request ID");
			const controller = new AbortController();
			const done = respond(id, send, reply => handle(request as Request, controller.signal, reply))
				.catch(failed).finally(() => { jobs.delete(id); });
			jobs.set(id, { controller, done });
		}
	} catch (error) {
		console.error(error);
		stop(1);
	} finally { stop(0); }
}
