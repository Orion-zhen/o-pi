import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { hostServices, type AgentProcess } from "../runtime/host-services.ts";
import { childInvocation } from "../runtime/invocation.ts";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ModelUsage } from "../stats/background-usage.ts";
import { PiJsonProgressAccumulator } from "./json-progress.ts";
import type { ProcessOutcome, ProcessRunOutput, ProcessRunProgress } from "./types.ts";

export interface AgentLaunch { args: string[]; cwd: string; env: NodeJS.ProcessEnv }

export interface ProcessRunOptions {
	signal?: AbortSignal;
	onUpdate?: (progress: ProcessRunProgress) => void;
	onUsage?: (message: ModelUsage) => void;
}

function spawnAgent({ args, cwd, env }: AgentLaunch, inherit: readonly string[]): AgentProcess {
	const childEnv = { ...buildChildEnv(inherit), ...env };
	if (hostServices) return hostServices.spawnAgent(args, cwd, childEnv);
	const invocation = childInvocation(args);
	return spawn(invocation.command, invocation.args, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
}

export async function runAgentProcess(timeoutMs: number, launch: AgentLaunch, options: ProcessRunOptions, inherit: readonly string[] = []): Promise<ProcessRunOutput> {
	const start = Date.now();
	const progress = new PiJsonProgressAccumulator();
	const stdoutDecoder = new StringDecoder("utf8");
	const stderrDecoder = new StringDecoder("utf8");
	let stdoutBuffer = "";
	let stderr = "";
	let processError: string | undefined;
	let parseErrors = 0;
	let termination: "timeout" | "aborted" | undefined;
	const snapshot = (): ProcessRunProgress => ({
		...progress.snapshot(), ...(stderr && { stderr }), durationMs: Date.now() - start,
	});

	const exitCode = await new Promise<number>((resolve, reject) => {
		const proc = spawnAgent(launch, inherit);
		let settled = false;
		let terminating = false;
		let progressError: { error: unknown } | undefined;
		let graceTimer: NodeJS.Timeout | undefined;
		let progressTimer: NodeJS.Timeout | undefined;
		let progressDirty = false;
		let lastProgressAt = 0;
		const progressIntervalMs = 50;
		const emitProgress = () => {
			if (!progressDirty || progressError !== undefined) return;
			progressDirty = false;
			lastProgressAt = Date.now();
			try { options.onUpdate?.(snapshot()); }
			catch (error) {
				progressError = { error };
				terminateProcess();
			}
		};
		const scheduleProgress = () => {
			if (options.onUpdate === undefined) return;
			progressDirty = true;
			const remaining = progressIntervalMs - (Date.now() - lastProgressAt);
			if (remaining <= 0) {
				if (progressTimer !== undefined) clearTimeout(progressTimer);
				progressTimer = undefined;
				emitProgress();
				return;
			}
			if (progressTimer === undefined) {
				progressTimer = setTimeout(() => {
					progressTimer = undefined;
					if (!settled) emitProgress();
				}, remaining);
			}
		};
		const finish = (code: number) => {
			if (settled) return;
			settled = true;
			stdoutBuffer += stdoutDecoder.end();
			stderr += stderrDecoder.end();
			if (stdoutBuffer.trim() !== "") processJsonLine(stdoutBuffer);
			clearTimeout(progressTimer);
			emitProgress();
			clearTimeout(timeout);
			clearTimeout(graceTimer);
			options.signal?.removeEventListener("abort", abort);
			proc.stdout.off("data", onStdout);
			proc.stderr.off("data", onStderr);
			proc.off("error", onError);
			proc.off("close", onClose);
			if (progressError === undefined) resolve(code);
			else reject(progressError.error);
		};
		const abort = () => terminateProcess("aborted");
		const terminateProcess = (reason?: "timeout" | "aborted") => {
			if (terminating || settled) return;
			terminating = true;
			termination = reason;
			proc.kill("SIGTERM");
			if (settled || proc.exitCode !== null) return;
			graceTimer = setTimeout(() => {
				if (proc.exitCode === null) proc.kill("SIGKILL");
			}, 2_000);
		};
		const processJsonLine = (line: string) => {
			if (progressError !== undefined || line.trim() === "") return;
			let update: ReturnType<typeof progress.consume>;
			try {
				update = progress.consume(parseJsonEvent(line));
			} catch {
				parseErrors++;
				return;
			}
			if (!update) return;
			if (update !== true) {
				try { options.onUsage?.(update); }
				catch (error) { progressError = { error }; terminateProcess(); return; }
			}
			scheduleProgress();
		};
		const onStdout = (chunk: Buffer) => {
			stdoutBuffer += stdoutDecoder.write(chunk);
			const lines = stdoutBuffer.split(/\r?\n/);
			stdoutBuffer = lines.pop() as string;
			for (const line of lines) processJsonLine(line);
		};
		const onStderr = (chunk: Buffer) => { stderr += stderrDecoder.write(chunk); };
		const onError = (error: Error) => { processError = error.message; };
		const onClose = (code: number | null) => finish(code === null ? 1 : code);

		const timeout = setTimeout(() => terminateProcess("timeout"), timeoutMs);
		proc.stdout.on("data", onStdout);
		proc.stderr.on("data", onStderr);
		proc.on("error", onError);
		proc.on("close", onClose);
		if (options.signal?.aborted) abort();
		else options.signal?.addEventListener("abort", abort, { once: true });
	});
	const finalProgress = snapshot();
	const { error, ...summary } = finalProgress;
	return {
		...summary,
		exitCode,
		outcome: processOutcome(finalProgress, exitCode, termination, processError, parseErrors),
		wrote: progress.wrote,
	};
}

function processOutcome(
	progress: ProcessRunProgress,
	exitCode: number,
	termination: "timeout" | "aborted" | undefined,
	processError: string | undefined,
	parseErrors: number,
): ProcessOutcome {
	if (termination === "aborted" || progress.stopReason === "aborted") {
		return { kind: "failed", reason: "aborted", message: "subagent aborted" };
	}
	if (parseErrors > 0) return {
		kind: "failed", reason: "protocol",
		message: `Pi JSON protocol error: ${parseErrors} malformed event${parseErrors === 1 ? "" : "s"}`,
	};
	if (progress.stopReason === "length") return {
		kind: "failed", reason: "length", message: "subagent output truncated: model output token limit reached",
	};
	if (termination === "timeout") return { kind: "failed", reason: "timeout", message: "subagent timed out" };
	if (processError !== undefined) return { kind: "failed", reason: "process", message: processError };
	if (progress.error !== undefined) return { kind: "failed", reason: "model", message: progress.error };
	if (exitCode !== 0) return { kind: "failed", reason: "exit", message: `subagent exited with code ${exitCode}` };
	if (progress.stopReason === "error") return { kind: "failed", reason: "model", message: "subagent stopReason: error" };
	if (progress.output.trim() === "") return { kind: "failed", reason: "empty", message: "empty output" };
	return { kind: "success" };
}

function buildChildEnv(inherit: readonly string[]): NodeJS.ProcessEnv {
	const allowed = new Set(["PATH", "PATHEXT", "HOME", "USERPROFILE", "SystemRoot", "TEMP", "TMP", "TERM", "COLORTERM", "LANG", "LC_ALL", ...inherit]);
	const prefixes = ["OPENAI_", "ANTHROPIC_", "OLLAMA_", "PI_", "NO_PROXY", "HTTP_PROXY", "HTTPS_PROXY"];
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === undefined) continue;
		if (allowed.has(key) || prefixes.some((prefix) => key.startsWith(prefix))) env[key] = value;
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
