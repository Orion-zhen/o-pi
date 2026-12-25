import { spawn } from "node:child_process";
import { win32 } from "node:path";
import type { WorkerProcess } from "../../client/session.ts";

export function launch(distro: string): WorkerProcess {
	if (process.platform !== "win32") throw new Error("WSL workspaces require a Windows host.");
	const { SystemRoot, USERPROFILE, PATH, TEMP } = process.env;
	if (!SystemRoot) throw new Error("Missing Windows SystemRoot");
	const program = win32.join(SystemRoot, "System32", "wsl.exe");
	const env = { SystemRoot, USERPROFILE, PATH, TEMP, WSL_UTF8: "1" };
	return {
		env,
		// /usr/bin/env 按发行版进程实际收到的 PATH 查找 worker。
		child: spawn(program, ["--distribution", distro, "--exec", "/usr/bin/env", "opi-remote-worker"], {
			stdio: "pipe", windowsHide: true, env,
		}),
		label: "WSL",
		spawnError: error => "code" in error && error.code === "ENOENT" ? `WSL not found: ${program}` : error.message,
		exitMessage: (code, stderr) => code === 127 ? `Install opi-remote-worker in the WSL distribution's PATH. ${stderr}` : stderr,
	};
}
