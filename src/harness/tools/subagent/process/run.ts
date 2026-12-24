import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { resolve as resolvePath } from "node:path";
import { isRecord } from "../../../platform/record.ts";
import { getAgentDir } from "../../../platform/storage/agent-paths.ts";
import type { ChildFrame, ChildTask, ObservedChildEvent } from "./protocol.ts";
import { hostServices, type HostServices } from "../../../platform/process/host-services.ts";
import { childInvocation } from "../../../platform/process/invocation.ts";
import type { ModelUsage } from "../../../observability/stats/background-usage.ts";
import { openChildChannel, type AskSubagentApproval } from "./channel.ts";
import { ChildProgress } from "./progress.ts";
import type { ProcessRunOutput, ProcessRunProgress, ProcessRunResult } from "../types.ts";

export interface ProcessRunOptions {
	askApproval: AskSubagentApproval;
	signal: AbortSignal;
	pause: AbortSignal;
	onUpdate?: (progress: ProcessRunProgress) => void;
	onUsage: (message: ModelUsage) => void;
	onEvent: (event: ObservedChildEvent) => void;
}

function localAgentSpawner(): HostServices["spawnAgent"] {
	const { command, args } = childInvocation([]);
	return (cwd, env, output) => {
		const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		child.stdout.on("data", output.stdout);
		child.stderr.on("data", output.stderr);
		child.on("error", output.error);
		child.once("close", output.close);
		return signal => { if (child.exitCode === null) child.kill(signal); };
	};
}

export async function runAgentProcess(timeoutMs: number, cwd: string, task: ChildTask, options: ProcessRunOptions, inherit: readonly string[] = []): Promise<ProcessRunResult> {
	const { signal, pause, askApproval, onUpdate, onUsage, onEvent } = options;
	signal.throwIfAborted();
	if (pause.aborted) return;
	// 先确定启动方式，嵌入式运行时不能启动子进程，也不应为它监听端口。
	const spawnAgent = hostServices?.spawnAgent ?? localAgentSpawner();
	await using channel = await openChildChannel(task, askApproval, signal, pause);
	signal.throwIfAborted();
	if (pause.aborted) return;
	const progress = new ChildProgress();
	let paused: Extract<ChildFrame, { type: "paused" }> | undefined;

	const start = Date.now();
	const stdoutDecoder = new StringDecoder("utf8");
	const stderrDecoder = new StringDecoder("utf8");
	let stdoutBuffer = "", stderr = "";
	let processError: string | undefined;
	let parseErrors = 0;
	let termination: "timeout" | "aborted" | undefined;

	const exitCode = await new Promise<number>((resolve, reject) => {
		let closed = false, terminating = false;
		let callbackError: { cause: unknown } | undefined;
		let graceTimer: NodeJS.Timeout | undefined;
		let progressTimer: NodeJS.Timeout | undefined;
		let dirty = false, lastUpdate = 0;

		function terminate(reason?: "timeout" | "aborted") {
			if (terminating || closed) return;
			terminating = true;
			termination = reason;
			kill("SIGTERM");
			graceTimer = setTimeout(() => kill("SIGKILL"), 2_000);
		}
		function deliver(notify: () => void) {
			if (callbackError) return;
			try { notify(); }
			catch (cause) { callbackError = { cause }; terminate(); }
		}
		function flush() {
			clearTimeout(progressTimer);
			progressTimer = undefined;
			if (!dirty) return;
			dirty = false;
			lastUpdate = Date.now();
			deliver(() => onUpdate?.({ ...progress.responseModel, durationMs: lastUpdate - start }));
		}
		function scheduleProgress() {
			if (!onUpdate) return;
			dirty = true;
			const remaining = 50 - (Date.now() - lastUpdate);
			if (remaining <= 0) flush();
			else progressTimer ??= setTimeout(flush, remaining);
		}
		function processJsonLine(line: string) {
			if (callbackError || !line.trim()) return;
			let result;
			try {
				const frame = parseJsonEvent(line);
				if (frame.type === "paused") { paused = frame; return; }
				result = progress.consume(frame);
			} catch { parseErrors++; return; }
			const { event, updated } = result;
			deliver(() => {
				onEvent(event);
				if (event.type === "message_end" && event.message.role === "assistant") onUsage(event.message);
			});
			if (updated && !callbackError) scheduleProgress();
		}
		function onStdout(chunk: Uint8Array) {
			const lines = stdoutDecoder.write(chunk).split("\n");
			const tail = lines.pop() ?? "";
			for (const line of lines) { processJsonLine(stdoutBuffer + line); stdoutBuffer = ""; }
			stdoutBuffer += tail;
		}
		const abort = () => terminate("aborted");
		function onClose(code: number | null) {
			closed = true;
			processJsonLine(stdoutBuffer + stdoutDecoder.end());
			stderr += stderrDecoder.end();
			flush();
			clearTimeout(timeout);
			clearTimeout(graceTimer);
			signal.removeEventListener("abort", abort);
			if (callbackError) reject(callbackError.cause);
			else resolve(code ?? 1);
		}

		const kill = spawnAgent(cwd, {
			...buildChildEnv(inherit), ...channel.env,
			PI_CODING_AGENT_DIR: resolvePath(getAgentDir()), PI_SUBAGENT_CHILD: task.profile ? "preset" : "general",
		}, {
			stdout: onStdout,
			stderr(chunk) { stderr += stderrDecoder.write(chunk); },
			error(error) { processError = error.message; },
			close: onClose,
		});
		const timeout = setTimeout(() => terminate("timeout"), timeoutMs);
		signal.addEventListener("abort", abort, { once: true });
		deliver(() => onUpdate?.({ durationMs: 0 }));
	});
	const { protocolError, ...summary } = paused ? progress.snapshot() : progress.summary();
	const durationMs = Date.now() - start;
	let failure = processError ?? protocolError;
	if (termination === "timeout") failure = "subagent timed out";
	else if (termination === "aborted") failure = "subagent aborted";
	else if (parseErrors > 0) failure = `Subagent protocol error: ${parseErrors} malformed event${parseErrors === 1 ? "" : "s"}`;
	if (paused && exitCode === 0 && failure === undefined) {
		if (!paused.checkpointId) return;
		return { checkpointId: paused.checkpointId, snapshot: { ...summary, durationMs } };
	}
	const error = failure ?? failureMessage(summary, exitCode);
	return { ...summary, durationMs, exitCode, ...(stderr && { stderr }), ...(error !== undefined && { error }) };
}

function failureMessage(progress: Pick<ProcessRunOutput, "output" | "stopReason" | "error">, exitCode: number): string | undefined {
	if (progress.stopReason === "aborted") return "subagent aborted";
	if (progress.stopReason === "length") return "subagent output truncated: model output token limit reached";
	if (progress.error !== undefined) return progress.error;
	if (exitCode !== 0) return `subagent exited with code ${exitCode}`;
	if (progress.stopReason === "error") return "subagent stopReason: error";
	if (progress.output.trim() === "") return "empty output";
}

function buildChildEnv(inherit: readonly string[]): NodeJS.ProcessEnv {
	const allowed = new Set(["PATH", "PATHEXT", "HOME", "USERPROFILE", "SystemRoot", "ProgramFiles", "TEMP", "TMP", "TERM", "COLORTERM", "LANG", "LC_ALL", ...inherit]);
	const prefixes = ["OPENAI_", "ANTHROPIC_", "OLLAMA_", "PI_", "NO_PROXY", "HTTP_PROXY", "HTTPS_PROXY"];
	const env: NodeJS.ProcessEnv = {};
	for (const key of allowed) if (process.env[key] !== undefined) env[key] = process.env[key];
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && prefixes.some(prefix => key.startsWith(prefix))) env[key] = value;
	}
	return env;
}

function parseJsonEvent(line: string): ChildFrame {
	const value: unknown = JSON.parse(line);
	if (!isRecord(value) || typeof value.type !== "string") throw new Error("Subagent event must be an object with a type");
	if (value.type === "message_start" && (!isRecord(value.message) || value.message.role !== "assistant")) {
		throw new Error("Expected assistant message_start");
	}
	return value as ChildFrame;
}
