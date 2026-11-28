import { win32 } from "node:path";

export interface SshTarget {
	readonly host: string;
	readonly root?: string;
}

export const SSH_TARGET_SYNTAX = "alias[:/absolute/path]";

export function parseSshTarget(value: string): SshTarget {
	const match = /^([\w][\w.-]*)(?::(\/[^\0\r\n]*))?$/u.exec(value);
	const host = match?.[1];
	const root = match?.[2];
	if (!host) throw new Error(`Expected --ssh ${SSH_TARGET_SYNTAX}. Set HostName and User in your OpenSSH config.`);
	// 远端 realpath 负责解析符号链接后的 ..。
	return root === undefined ? { host } : { host, root };
}

export function sshProgram(): string {
	if (process.platform !== "win32") return "ssh";
	const root = process.env.SystemRoot;
	if (!root) throw new Error("Missing Windows SystemRoot");
	return win32.join(root, "System32", "OpenSSH", "ssh.exe");
}

export function sshEnv(): NodeJS.ProcessEnv {
	if (process.platform === "win32") {
		const { SystemRoot, USERPROFILE, USERNAME, PATH, TEMP, SSH_AUTH_SOCK, PROGRAMDATA } = process.env;
		return { SystemRoot, USERPROFILE, USERNAME, PATH, TEMP, SSH_AUTH_SOCK, PROGRAMDATA };
	}
	const { HOME, USER, PATH, SSH_AUTH_SOCK, LANG } = process.env;
	return { HOME, USER, PATH, SSH_AUTH_SOCK, LANG };
}

export function sshArgs(host: string): string[] {
	return ["-T", "-a", "-x", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oClearAllForwardings=yes", "-oPermitLocalCommand=no", "-oConnectTimeout=10", "-oServerAliveInterval=15", "-oServerAliveCountMax=2",
		"--", host];
}
