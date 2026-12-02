import { createReadStream } from "node:fs";

type SessionRecord =
	| { type: "session"; cwd: string; timestamp: string }
	| { type: "session_info"; name: string }
	| { type: "message"; role: "assistant" | "user"; timestamp: number; texts: Iterable<string> }
	| { type: "other" };
type ReadRecord = (entry: SessionRecord) => boolean;
const string = (value: unknown): string => typeof value === "string" ? value : "";
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function* textBlocks(content: unknown): Generator<string> {
	if (typeof content === "string") yield content;
	else if (Array.isArray(content)) {
		for (const block of content) if (object(block) && block.type === "text" && typeof block.text === "string") yield block.text;
	}
}

function readLine(line: string, read: ReadRecord): boolean {
	let entry: unknown;
	try { entry = JSON.parse(line); }
	catch (error) { if (error instanceof SyntaxError) return false; throw error; }
	if (!object(entry)) return false;
	if (entry.type === "session") return read({ type: "session", cwd: string(entry.cwd), timestamp: string(entry.timestamp) });
	if (entry.type === "session_info") return read({ type: "session_info", name: string(entry.name) });
	const message = entry.message;
	if (entry.type === "message" && object(message) && (message.role === "user" || message.role === "assistant")) {
		const timestamp = typeof message.timestamp === "number" ? message.timestamp : Date.parse(string(entry.timestamp));
		return read({ type: "message", role: message.role, timestamp, texts: textBlocks(message.content) });
	}
	return read({ type: "other" });
}

/** 跳过损坏行。消费者返回 true 时停止读取并关闭文件。 */
export async function readSessionFile(file: string, read: ReadRecord, signal?: AbortSignal): Promise<void> {
	signal?.throwIfAborted();
	const input = createReadStream(file, { encoding: "utf8", highWaterMark: 64 * 1024, signal });
	const closed = new Promise<void>((resolve) => input.once("close", resolve));
	let parts: string[] = [];
	try {
		for await (const chunk of input as AsyncIterable<string>) {
			signal?.throwIfAborted();
			let start = 0;
			while (start < chunk.length) {
				const end = chunk.indexOf("\n", start);
				if (end < 0) { parts.push(chunk.slice(start)); break; }
				let line = chunk.slice(start, end);
				if (parts.length) { parts.push(line); line = parts.join(""); parts = []; }
				if (readLine(line, read)) return;
				start = end + 1;
			}
		}
		if (parts.length) readLine(parts.join(""), read);
	} finally { input.destroy(); await closed; }
}
