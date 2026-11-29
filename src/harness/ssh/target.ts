export interface SshTarget {
	readonly host: string;
	readonly path: string;
}

export const SSH_TARGET_SYNTAX = "alias[:path]";

export function isSshHost(value: unknown): value is string {
	return typeof value === "string" && /^\w[\w.-]*$/u.test(value);
}

export function isSshRoot(value: unknown): value is string {
	return typeof value === "string" && /^\/[^\0\r\n]*$/u.test(value);
}

export function formatSshLocation(host: string, path: string): string {
	return `ssh://${host}${path && !path.startsWith("/") ? ":" : ""}${path}`;
}

export function parseSshAddress(value: string, syntax: "cli" | "workspace"): SshTarget | undefined {
	const end = value.search(syntax === "cli" ? /:/ : /[:/]/);
	const host = end < 0 ? value : value.slice(0, end);
	if (!isSshHost(host)) return;
	const path = end < 0 ? "" : value.slice(value[end] === ":" ? end + 1 : end);
	if (!/[\0\r\n]/u.test(path)) return { host, path };
}

export function parseSshTarget(value: string): SshTarget {
	const target = parseSshAddress(value, "cli");
	if (!target) throw new Error(`Expected ${SSH_TARGET_SYNTAX}. Set HostName and User in your OpenSSH config.`);
	return target;
}
