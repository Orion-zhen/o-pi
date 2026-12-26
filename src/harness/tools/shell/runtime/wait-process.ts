import { killProcessTree } from "./process-tree.ts";
import { exitStatus, spawnShell, type ShellCommand } from "./spawn.ts";

const EXIT_STDIO_GRACE_MS = 100;

export class ShellTimeoutError extends Error {
	constructor(timeout: number, readonly shellExit?: { exitCode: number; afterSeconds: number }) {
		super(`timeout:${timeout}`);
	}
}

/** 正常等 close 收齐输出。后台进程仍占用管道时，退出后连续静默 100 ms 即结束。 */
export function runShell(command: ShellCommand, onData: (data: Buffer) => void, signal?: AbortSignal, timeout?: number) {
	return spawnShell(command, signal, async (child, startedAt) => {
		const { promise, resolve, reject } = Promise.withResolvers<number | null>();
		let idle: NodeJS.Timeout | undefined;
		let exitedAfter: number | undefined;
		let expired: number | undefined;
		const stop = () => { if (child.pid) killProcessTree(child.pid); };
		const deadline = timeout === undefined ? undefined : setTimeout(() => {
			expired = timeout;
			stop();
		}, timeout * 1000 - (performance.now() - startedAt));
		const exit = (code: number | null) => {
			if (expired === undefined) exitedAfter = Math.round((performance.now() - startedAt) / 100) / 10;
			idle = setTimeout(() => resolve(code), EXIT_STDIO_GRACE_MS);
		};
		const output = (chunk: Buffer) => {
			idle?.refresh();
			onData(chunk);
		};
		child.once("error", reject);
		child.once("exit", exit);
		child.once("close", resolve);
		child.stdout.on("data", output);
		child.stderr.on("data", output);
		signal?.addEventListener("abort", stop, { once: true });
		try {
			const exitCode = exitStatus(await promise, child.signalCode);
			if (expired !== undefined) {
				throw new ShellTimeoutError(expired, exitedAfter === undefined ? undefined : { exitCode, afterSeconds: exitedAfter });
			}
			return exitCode;
		} finally {
			clearTimeout(deadline);
			clearTimeout(idle);
			signal?.removeEventListener("abort", stop);
			child.off("error", reject);
			child.off("exit", exit);
			child.off("close", resolve);
			child.stdout.off("data", output);
			child.stderr.off("data", output);
		}
	});
}
