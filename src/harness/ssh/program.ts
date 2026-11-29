import { win32 } from "node:path";

export function sshProgram(): string {
	if (process.platform !== "win32") return "ssh";
	const root = process.env.SystemRoot;
	if (!root) throw new Error("Missing Windows SystemRoot");
	return win32.join(root, "System32", "OpenSSH", "ssh.exe");
}
