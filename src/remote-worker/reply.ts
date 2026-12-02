import type { ResponseFrame, Value } from "../harness/remote-workspaces/protocol.ts";

export interface Reply {
	output(bytes: Buffer): Promise<void>;
	json(value: unknown): Promise<void>;
	record(value: unknown): Promise<void>;
	update(text?: string): Promise<void>;
}

export function errorFrame(id: number, error: unknown): ResponseFrame {
	const code = error instanceof Error && "code" in error && typeof error.code === "string"
		&& ("syscall" in error || error.code === "ABORT_ERR" || error.code === "ESTALE") ? error.code : null;
	return [id, "error", code, (error instanceof Error ? error.message : String(error)).slice(0, 1024)];
}

/** 同一请求按调用顺序发送，结束帧等已排队的输出写完。 */
export async function respond(id: number, send: (...frame: ResponseFrame) => Promise<void>, run: (reply: Reply) => Promise<Value | void>) {
	let pending = Promise.resolve();
	function write(bytes: Buffer, update = false) {
		return pending = pending.then(async () => {
			// Base64 编码后的帧不能超过宿主的 64 KiB 上限。
			for (let at = 0; at < bytes.length; at += 32768) {
				await send(id, "data", bytes.subarray(at, at + 32768).toString("base64"));
			}
			if (update) await send(id, "update");
		});
	}
	const jsonBytes = (value: unknown) => Buffer.from(JSON.stringify(value));
	let final: ResponseFrame;
	try {
		const value = await run({
			output: write,
			json: value => write(jsonBytes(value)),
			record: value => write(jsonBytes(value), true),
			update: (text = "") => write(Buffer.from(text), true),
		});
		final = [id, "ok", value ?? null];
	} catch (error) { final = errorFrame(id, error); }
	await pending;
	await send(...final);
}
