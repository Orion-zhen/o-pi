import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { hostServices, type AgentProcess } from "../runtime/host-services.ts";
import { childInvocation } from "../runtime/invocation.ts";
import type { ModelUsage } from "../stats/background-usage.ts";
import { openApprovalChannel, type AskSubagentApproval } from "./approval.ts";
import { PiJsonProgressAccumulator } from "./json-progress.ts";
import type { ProcessRunOutput, ProcessRunProgress } from "./types.ts";

export interface AgentLaunch { args: string[]; cwd: string; env: NodeJS.ProcessEnv }

export interface ProcessRunOptions {
	askApproval?: AskSubagentApproval;
	signal: AbortSignal;
	onUpdate?: (progress: ProcessRunProgress) => void;
	onUsage: (message: ModelUsage) => void;
	onEvent?: (event: JsonAgentSessionEvent) => void;
}

function spawnAgent({ args, cwd, env }: AgentLaunch, inherit: readonly string[], approvalEnv: NodeJS.ProcessEnv | undefined): AgentProcess {
	const childEnv = { ...buildChildEnv(inherit), ...env, ...approvalEnv };
	if (hostServices) return hostServices.spawnAgent(args, cwd, childEnv);
	const invocation = childInvocation(args);
	return spawn(invocation.command, invocation.args, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
}

export async function runAgentProcess(timeoutMs: number, launch: AgentLaunch, options: ProcessRunOptions, inherit: readonly string[] = []): Promise<ProcessRunOutput> {
	const { signal, askApproval, onUpdate, onUsage, onEvent } = options;
	await using approval = askApproval && !signal.aborted ? await openApprovalChannel(askApproval, signal) : undefined;
	const progress = new PiJsonProgressAccumulator();
	if (signal.aborted) return { ...progress.summary(), durationMs: 0, exitCode: 1, error: "subagent aborted" };

	const start = Date.now();
	const stdoutDecoder = new StringDecoder("utf8");
	const stderrDecoder = new StringDecoder("utf8");
	let stdoutBuffer = "", stderr = "";
	let processError: string | undefined;
	let parseErrors = 0;
	let termination: "timeout" | "aborted" | undefined;

	const exitCode = await new Promise<number>((resolve, reject) => {
		const proc = spawnAgent(launch, inherit, approval?.env);
		let closed = false, terminating = false;
		let callbackError: { cause: unknown } | undefined;
		let graceTimer: NodeJS.Timeout | undefined;
		let progressTimer: NodeJS.Timeout | undefined;
		let dirty = false, lastUpdate = 0;

		function terminate(reason?: "timeout" | "aborted") {
			if (terminating || closed) return;
			terminating = true;
			termination = reason;
			proc.kill("SIGTERM");
			if (proc.exitCode !== null) return;
			graceTimer = setTimeout(() => { if (proc.exitCode === null) proc.kill("SIGKILL"); }, 2_000);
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
			deliver(() => onUpdate?.({ ...progress.activity(), durationMs: lastUpdate - start }));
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
			let event: JsonAgentSessionEvent, updated: boolean;
			try {
				event = parseJsonEvent(line);
				updated = progress.consume(event);
			} catch { parseErrors++; return; }
			deliver(() => {
				onEvent?.(event);
				if (event.type === "message_end" && event.message.role === "assistant") onUsage(event.message);
			});
			if (updated && !callbackError) scheduleProgress();
		}
		function onStdout(chunk: Buffer) {
			const lines = stdoutDecoder.write(chunk).split("\n");
			const tail = lines.pop() ?? "";
			for (const line of lines) { processJsonLine(stdoutBuffer + line); stdoutBuffer = ""; }
			stdoutBuffer += tail;
		}
		const onStderr = (chunk: Buffer) => { stderr += stderrDecoder.write(chunk); };
		const onError = (error: Error) => { processError = error.message; };
		const abort = () => terminate("aborted");
		function onClose(code: number | null) {
			closed = true;
			processJsonLine(stdoutBuffer + stdoutDecoder.end());
			stderr += stderrDecoder.end();
			flush();
			clearTimeout(timeout);
			clearTimeout(graceTimer);
			signal.removeEventListener("abort", abort);
			proc.stdout.off("data", onStdout);
			proc.stderr.off("data", onStderr);
			proc.off("error", onError);
			proc.off("close", onClose);
			if (callbackError) reject(callbackError.cause);
			else resolve(code ?? 1);
		}

		const timeout = setTimeout(() => terminate("timeout"), timeoutMs);
		proc.stdout.on("data", onStdout);
		proc.stderr.on("data", onStderr);
		proc.on("error", onError);
		proc.on("close", onClose);
		signal.addEventListener("abort", abort, { once: true });
	});
	const summary = progress.summary();
	const error = failureMessage(summary, exitCode, termination, processError, parseErrors);
	return { ...summary, durationMs: Date.now() - start, exitCode, ...(stderr && { stderr }), ...(error !== undefined && { error }) };
}

function failureMessage(
	progress: Pick<ProcessRunOutput, "output" | "stopReason" | "error">,
	exitCode: number,
	termination: "timeout" | "aborted" | undefined,
	processError: string | undefined,
	parseErrors: number,
): string | undefined {
	if (termination === "aborted" || progress.stopReason === "aborted") return "subagent aborted";
	if (parseErrors > 0) return `Pi JSON protocol error: ${parseErrors} malformed event${parseErrors === 1 ? "" : "s"}`;
	if (progress.stopReason === "length") return "subagent output truncated: model output token limit reached";
	if (termination === "timeout") return "subagent timed out";
	if (processError !== undefined) return processError;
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

function parseJsonEvent(line: string): JsonAgentSessionEvent {
	const value: unknown = JSON.parse(line);
	if (typeof value !== "object" || value === null || Array.isArray(value) || typeof Reflect.get(value, "type") !== "string") {
		throw new Error("Pi JSON event must be an object with a type");
	}
	return value as JsonAgentSessionEvent;
}
