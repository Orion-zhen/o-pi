export interface SshTarget {
	readonly host: string;
	readonly root?: string;
}

export const SSH_TARGET_SYNTAX = "alias[:/absolute/path]";

export function isSshHost(value: unknown): value is string {
	return typeof value === "string" && /^\w[\w.-]*$/u.test(value);
}

export function isSshRoot(value: unknown): value is string {
	return typeof value === "string" && /^\/[^\0\r\n]*$/u.test(value);
}

export function parseSshAddress(value: string, syntax: "cli" | "workspace"): SshTarget | undefined {
	const end = value.search(syntax === "cli" ? /:/ : /\//);
	const host = end < 0 ? value : value.slice(0, end);
	if (!isSshHost(host)) return;
	if (end < 0) return { host };
	const root = value.slice(syntax === "cli" ? end + 1 : end);
	if (isSshRoot(root)) return { host, root };
}

export function parseSshTarget(value: string): SshTarget {
	const target = parseSshAddress(value, "cli");
	if (!target) throw new Error(`Expected ${SSH_TARGET_SYNTAX}. Set HostName and User in your OpenSSH config.`);
	return target;
}
