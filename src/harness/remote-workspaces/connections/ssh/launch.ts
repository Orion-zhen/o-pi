import { spawn } from "node:child_process";
import { win32 } from "node:path";
import type { WorkerProcess } from "../../client/session.ts";

export function sshProgram(): string {
	if (process.platform !== "win32") return "ssh";
	const root = process.env.SystemRoot;
	if (!root) throw new Error("Missing Windows SystemRoot");
	return win32.join(root, "System32", "OpenSSH", "ssh.exe");
}

function sshEnv(): NodeJS.ProcessEnv {
	if (process.platform === "win32") {
		const { SystemRoot, USERPROFILE, USERNAME, PATH, TEMP, SSH_AUTH_SOCK, PROGRAMDATA } = process.env;
		return { SystemRoot, USERPROFILE, USERNAME, PATH, TEMP, SSH_AUTH_SOCK, PROGRAMDATA };
	}
	const { HOME, USER, PATH, SSH_AUTH_SOCK, LANG } = process.env;
	return { HOME, USER, PATH, SSH_AUTH_SOCK, LANG };
}

function sshArgs(host: string): string[] {
	return ["-T", "-a", "-x", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oClearAllForwardings=yes", "-oPermitLocalCommand=no", "-oConnectTimeout=10", "-oServerAliveInterval=15", "-oServerAliveCountMax=2",
		"--", host];
}

// 已保存的技能来源使用 alias:path，续聊时必须匹配同一标识。
export const skillSourceId = (authority: string, root: string) => `${authority}:${root}`;
export const agentEnvironment = ["SSH_AUTH_SOCK", "USER", "USERNAME", "PROGRAMDATA"];

export function launch(host: string): WorkerProcess {
	const program = sshProgram();
	return {
		child: spawn(program, [...sshArgs(host), "opi-remote-worker"], { stdio: "pipe", env: sshEnv(), windowsHide: true }),
		label: "SSH",
		spawnError: error => "code" in error && error.code === "ENOENT" ? `OpenSSH client not found: ${program}` : error.message,
		exitMessage: (code, stderr) => code === 127 ? `Install opi-remote-worker in the remote SSH PATH. ${stderr}` : stderr,
	};
}
