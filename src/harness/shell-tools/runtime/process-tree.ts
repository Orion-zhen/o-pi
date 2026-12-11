import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
const trackedDetachedChildPids = new Set<number>();
process.once("exit", killTrackedDetachedChildren);

export function trackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.add(pid);
}

export function untrackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.delete(pid);
}

function killTrackedDetachedChildren(): void {
	if (trackedDetachedChildPids.size === 0) return;
	if (process.platform === "win32") {

		const pidArgs = [...trackedDetachedChildPids].flatMap((pid) => ["/PID", String(pid)]);
		spawnSync(getTaskkillPath(), ["/F", "/T", ...pidArgs], {
			stdio: "ignore",
			timeout: 2000,
			windowsHide: true,
		});
	} else {
		for (const pid of trackedDetachedChildPids) {
			killProcessTree(pid);
		}
	}
	trackedDetachedChildPids.clear();
}

function getTaskkillPath(): string {
	return join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
}

export function killProcessTree(pid: number): void {
	if (process.platform === "win32") {
		try {
			const child = spawn(getTaskkillPath(), ["/F", "/T", "/PID", String(pid)], {
				stdio: "ignore",
				detached: true,
				windowsHide: true,
			});

			child.once("error", () => {});
		} catch {

		}
	} else {
		if (process.platform === "darwin") {

			try {
				process.kill(-pid, "SIGSTOP");
			} catch {

			}
		}

		try {
			process.kill(-pid, "SIGKILL");
		} catch {

			try {
				process.kill(pid, "SIGKILL");
			} catch {

			}
		}
	}
}
