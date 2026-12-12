/*
 * Portions of this file are derived from:
 * - ansi-regex (https://github.com/chalk/ansi-regex)
 * - strip-ansi (https://github.com/chalk/strip-ansi)
 *
 * MIT License
 *
 * Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { BashExecutionMessage } from "../../session/history/messages.ts";
import type { BashOperations } from "./runtime/local-operations.ts";
import { createCaptureLog } from "./output/log.ts";
import { takeTailBytes } from "./output/utf8.ts";

export type BashResult = Omit<BashExecutionMessage, "role" | "command" | "timestamp" | "excludeFromContext">;

const MAX_BYTES = 50 * 1024;
const MAX_LINES = 2000;

const ST = "(?:\\u0007|\\u001B\\u005C|\\u009C)";

const OSC_START = "\\u001B\\]";

const CSI_START = "(?:(?:\\u001B\\[|\\u009B)[<=>]|[\\u001B\\u009B][[\\]()#;?]*)(?:\\d{1,4}(?:[;:]\\d{0,4})*)?";
const CSI_FINAL = "[\\dA-PR-TZcf-nq-uy=><~]";

const ansiRegex = new RegExp(`(?:${OSC_START}[\\s\\S]*?${ST})|${CSI_START}${CSI_FINAL}`, "g");

const unfinishedAnsiAtEndRegex = new RegExp(
	`(?:${OSC_START}(?:[^\\u0007\\u009C\\u001B]|\\u001B(?!\\\\))*|${CSI_START})$`,
);

const MAX_PENDING_ANSI_LENGTH = 256;

function splitIncompleteAnsiSuffix(value: string): { complete: string; pending: string } {
	if (!value.includes("\u001B") && !value.includes("\u009B")) {
		return { complete: value, pending: "" };
	}
	const windowStart = Math.max(0, value.length - MAX_PENDING_ANSI_LENGTH);
	const match = unfinishedAnsiAtEndRegex.exec(value.slice(windowStart));
	if (!match) {
		return { complete: value, pending: "" };
	}
	const splitAt = windowStart + match.index;
	return { complete: value.slice(0, splitAt), pending: value.slice(splitAt) };
}

function tail(output: string) {
	const lines = output.split("\n");
	if (output.endsWith("\n")) lines.pop();
	if (lines.length <= MAX_LINES && Buffer.byteLength(output) <= MAX_BYTES) return output;
	const kept: string[] = [];
	let remaining = MAX_BYTES;
	for (const line of lines.reverse()) {
		if (kept.length >= MAX_LINES) break;
		if (kept.length) remaining--;
		const bytes = Buffer.byteLength(line);
		if (bytes > remaining) {
			if (remaining > 0 && (!kept.length || (line.trim() && kept.every(text => !text.trim())))) {
				kept.push(takeTailBytes(line, remaining));
			}
			break;
		}
		remaining -= bytes;
		kept.push(line);
	}
	return kept.reverse().join("\n");
}

/** 用户直接执行的命令保留连续输出，超限时单独保存完整日志。 */
export async function executeUserBash(command: string, cwd: string, operations: BashOperations,
	{ signal, onChunk }: { signal: AbortSignal; onChunk(text: string): void }): Promise<BashResult> {
	const decoder = new TextDecoder();
	const chunks: string[] = [];
	let pending = "";
	let bytes = 0;
	let discarded = false;
	let accepting = true;
	const log = await createCaptureLog({ temporary: true }, Infinity);
	function append(raw: string) {
		const text = raw.replace(ansiRegex, "").replace(/[\x00-\x08\x0B-\x1F\uFFF9-\uFFFB]/g, "");
		if (!text) return;
		const buffer = Buffer.from(text);
		log.append(buffer);
		chunks.push(text);
		bytes += buffer.length;
		if (bytes > MAX_BYTES * 2) {
			const suffix = takeTailBytes(chunks.join(""), MAX_BYTES + 4);
			chunks.length = 0;
			chunks.push(suffix);
			bytes = Buffer.byteLength(suffix);
			discarded = true;
		}
		onChunk(text);
	}
	function onData(data: Buffer) {
		if (!accepting) return;
		const split = splitIncompleteAnsiSuffix(pending + decoder.decode(data, { stream: true }));
		pending = split.pending;
		append(split.complete);
	}
	let exitCode: number | null = null;
	try {
		({ exitCode } = await operations.exec(command, cwd, { signal, onData }));
	} catch (error) {
		if (!signal.aborted) {
			accepting = false;
			await log.discard();
			throw error;
		}
	}
	accepting = false;
	const cancelled = signal.aborted;
	append(pending + decoder.decode());
	const raw = chunks.join("");
	const output = tail(raw);
	const truncated = discarded || output !== raw;
	const saved = truncated ? await log.finish() : await log.discard();
	return { output, exitCode: cancelled ? undefined : exitCode ?? undefined, cancelled, truncated,
		...(saved && (saved.kind === "unavailable" ? { fullOutputError: saved.error } : { fullOutputPath: saved.path })) };
}
