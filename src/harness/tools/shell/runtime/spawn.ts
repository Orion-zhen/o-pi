import { spawn, type ChildProcessByStdio } from "node:child_process";
import { existsSync } from "node:fs";
import { constants } from "node:os";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { SHELL_COMMAND_ENV_VAR, type ShellConfig } from "../../../platform/process/shell-config.ts";
import { killProcessTree, trackDetachedChildPid, untrackDetachedChildPid } from "./process-tree.ts";

export interface ShellCommand {
	shell: ShellConfig;
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
}

export type ShellChild = ChildProcessByStdio<Writable | null, Readable, Readable>;

export function exitStatus(code: number | null, signal: NodeJS.Signals | null) {
	if (code !== null) return code;
	if (signal === null) throw new Error("Missing shell exit status");
	return 128 + constants.signals[signal];
}

export async function spawnShell({ shell, command, cwd, env }: ShellCommand, signal: AbortSignal | undefined,
	wait: (child: ShellChild, startedAt: number) => Promise<number>) {
	signal?.throwIfAborted();
	const { executable, args, transport } = shell;
	const options = {
		cwd, detached: process.platform !== "win32", windowsHide: true,
		env: transport === "env" ? { ...env, [SHELL_COMMAND_ENV_VAR]: command } : env,
	};
	const child = transport === "stdin"
		? spawn(executable, args, { ...options, stdio: "pipe" })
		: spawn(executable, transport === "argv" ? [...args, command] : args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
	// 按 Pi 12bc72fe 从 spawn 返回时计时，进程登记也占用超时预算。
	const startedAt = performance.now();
	if (child.pid) trackDetachedChildPid(child.pid);
	let code: number;
	try {
		[code] = await Promise.all([wait(child, startedAt), child.stdin && pipeline([command], child.stdin)]);
	} catch (error) {
		signal?.throwIfAborted();
		if (child.pid && child.exitCode === null && child.signalCode === null) killProcessTree(child.pid);
		if (error instanceof Error && "code" in error && error.code === "ENOENT" && !existsSync(cwd)) {
			throw new Error(`Working directory does not exist: ${cwd}`, { cause: error });
		}
		throw error;
	} finally {
		child.stdout.destroy();
		child.stderr.destroy();
		if (child.pid) untrackDetachedChildPid(child.pid);
	}
	signal?.throwIfAborted();
	return code;
}
