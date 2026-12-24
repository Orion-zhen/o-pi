import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../..", import.meta.url));
export const agentRoot = `${root}/configs`;

export function benchmarkEnv(extra = {}) {
	return { ...process.env, PI_CODING_AGENT_DIR: agentRoot, PI_OFFLINE: "1", ...extra };
}

export function run(command, args, options = {}) {
	const normalized = typeof options === "boolean" ? { capture: options, env: benchmarkEnv() } : options;
	const result = spawnSync(command, args, {
		cwd: normalized.cwd ?? root,
		env: normalized.env ?? process.env,
		encoding: "utf8",
		maxBuffer: normalized.maxBuffer ?? 20 * 1024 * 1024,
		stdio: normalized.capture ? ["ignore", "pipe", "pipe"] : "ignore",
	});
	if (result.error !== undefined) throw result.error;
	if (result.status !== 0) throw new Error(`${command} exited with ${result.status}: ${result.stderr ?? ""}`);
	return result.stdout?.trim() ?? "";
}

export function measureProcess(command, args, { warmups, runs, ...options }) {
	const samples = [];
	for (let index = 0; index < warmups + runs; index += 1) {
		const started = performance.now();
		run(command, args, options);
		if (index >= warmups) samples.push(performance.now() - started);
	}
	return samples;
}

export function measureJsonWorker(worker, args, { warmups, runs, ...options }) {
	const samples = [];
	for (let index = 0; index < warmups + runs; index += 1) {
		const output = run(process.execPath, [worker, ...args], { ...options, capture: true });
		if (index >= warmups) {
			try {
				samples.push(JSON.parse(output));
			} catch (error) {
				throw new Error(`benchmark worker returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}
	return samples;
}

export function measureOperation(operation, { warmups, runs }) {
	const samples = [];
	for (let index = 0; index < warmups + runs; index += 1) {
		const started = performance.now();
		operation();
		if (index >= warmups) samples.push(performance.now() - started);
	}
	return samples;
}

export async function measureAsyncOperation(operation, { warmups, runs }) {
	const samples = [];
	for (let index = 0; index < warmups + runs; index += 1) {
		const started = performance.now();
		await operation();
		if (index >= warmups) samples.push(performance.now() - started);
	}
	return samples;
}
