import type { RemoteTarget } from "../target.ts";

const SSH_TARGET_SYNTAX = "alias[:path]";

function isSshHost(value: unknown): value is string {
	return typeof value === "string" && /^\w[\w.-]*$/u.test(value);
}

function parseSshAddress(value: string, syntax: "cli" | "workspace"): RemoteTarget | undefined {
	const end = value.search(syntax === "cli" ? /:/ : /[:/]/);
	const host = end < 0 ? value : value.slice(0, end);
	if (!isSshHost(host)) return;
	const path = end < 0 ? "" : value.slice(value[end] === ":" ? end + 1 : end);
	if (!/[\0\r\n]/u.test(path)) return { protocol: "ssh", authority: host, path };
}

export function parseSshTarget(value: string | boolean): RemoteTarget {
	if (typeof value !== "string") throw new Error(`Expected --ssh ${SSH_TARGET_SYNTAX}`);
	const target = parseSshAddress(value, "cli");
	if (!target) throw new Error(`Expected ${SSH_TARGET_SYNTAX}. Set HostName and User in your OpenSSH config.`);
	return target;
}

export const sshAddress = {
	name: "ssh",
	cliSyntax: SSH_TARGET_SYNTAX,
	cliHelp: "Use an OpenSSH host alias (paths relative to remote $HOME unless absolute)",
	parseCli: parseSshTarget,
	formatCli: (authority: string, cwd: string) => `${authority}:${cwd}`,
	parseLocation: (value: string) => parseSshAddress(value, "workspace"),
	validAuthority: isSshHost,
} as const;
