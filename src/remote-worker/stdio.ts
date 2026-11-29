import { once } from "node:events";
import type { Request, RequestFrame, ResponseFrame, Value, WorkspaceInfo } from "./protocol.ts";

export interface Reply {
	output(bytes: Buffer): Promise<void>;
	update(): Promise<void>;
}

type Handler = (request: Request, signal: AbortSignal, reply: Reply) => Promise<Value | void>;

export interface BoundWorkspace {
	info: WorkspaceInfo;
	handle: Handler;
	dispose(): void;
}

function parseFrame(line: string): RequestFrame {
	const frame: unknown = JSON.parse(line);
	if (!Array.isArray(frame)) throw new Error("Invalid worker frame");
	const [id, op, path]: unknown[] = frame;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || typeof op !== "string") throw new Error("Invalid worker frame");
	if (op === "open-workspace" && (frame.length !== 3 || typeof path !== "string")) throw new Error("Invalid workspace handshake");
	if (op === "cancel" && frame.length !== 2) throw new Error("Invalid worker cancellation");
	return frame as RequestFrame;
}

export async function serve(lines: AsyncIterable<string>, openWorkspace: (input: string) => BoundWorkspace) {
	const shutdown = new AbortController();
	let workspace: BoundWorkspace | null | undefined;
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
		} catch {
			if (!shutdown.signal.aborted) failed();
		}
	}
	function sendError(id: number, e: unknown) {
		const code = e instanceof Error && "code" in e && typeof e.code === "string"
			&& ("syscall" in e || e.code === "ABORT_ERR" || e.code === "ESTALE") ? e.code : null;
		return send(id, "error", code, (e instanceof Error ? e.message : String(e)).slice(0, 1024));
	}
	async function respond(handle: Handler, id: number, request: Request, signal: AbortSignal) {
		let value: Value | void;
		try {
			if (request[0] === "model-shell") {
				const call: unknown = request[1];
				if (!call || typeof call !== "object" || !("shell" in call) || call.shell !== "bash" && call.shell !== "powershell") {
					throw new Error("Unknown model shell");
				}
			}
			value = await handle(request, signal, {
				async output(bytes) {
					// 一帧不超过宿主的 64 KiB 上限。
					for (let at = 0; at < bytes.length; at += 32768) {
						await send(id, "data", bytes.subarray(at, at + 32768).toString("base64"));
					}
				},
				update: () => send(id, "update"),
			});
		} catch (error) {
			return sendError(id, error);
		}
		await send(id, "ok", value ?? null);
	}

	try {
		for await (const line of lines) {
			if (shutdown.signal.aborted) break;
			const [id, ...request] = parseFrame(line);
			if (workspace === undefined) {
				if (request[0] !== "open-workspace") throw new Error("Expected workspace handshake");
				try { workspace = openWorkspace(request[1]); }
				catch (error) {
					workspace = null;
					await sendError(id, error);
					continue;
				}
				await send(id, "ok", workspace.info);
				continue;
			}
			if (workspace === null || request[0] === "open-workspace") throw new Error("Unexpected request after workspace handshake");
			if (request[0] === "cancel") {
				const job = jobs.get(id);
				if (job) cancel(job.controller);
				continue;
			}
			if (jobs.has(id)) throw new Error("Duplicate worker request ID");
			const controller = new AbortController();
			const { handle } = workspace;
			const done = Promise.resolve().then(() => respond(handle, id, request, controller.signal)).catch(failed).finally(() => { jobs.delete(id); });
			jobs.set(id, { controller, done });
		}
	} catch (error) {
		console.error(error);
		stop(1);
	}
	stop(0);
}
