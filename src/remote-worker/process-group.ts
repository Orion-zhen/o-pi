import type { ChildProcessWithoutNullStreams } from "node:child_process";

export function stopProcessGroup(child: Pick<ChildProcessWithoutNullStreams, "pid" | "stdout" | "stderr">): void {
	if (child.pid !== undefined) {
		try { process.kill(-child.pid, "SIGKILL"); }
		catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error; }
	}
	// 已脱离进程组的后代也可能持有输出管道，取消不等待它关闭。
	child.stdout.destroy();
	child.stderr.destroy();
}
