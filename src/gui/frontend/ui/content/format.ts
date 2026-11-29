import { sshLocation } from "../../../shared/workspace-location.ts";

export function workspaceLabel(cwd: string): string {
	const ssh = sshLocation(cwd);
	if (ssh) return `${ssh.host}:${ssh.root?.split("/").filter(Boolean).at(-1) ?? "/"}`;
	return cwd.split(/[/\\]/).filter(Boolean).at(-1) ?? cwd;
}

export function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function pretty(value: unknown): string {
	return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
}
export { clean } from "../../../shared/text.ts";
export function safeLink(url: string): boolean {
	try {
		return ["https:", "http:", "mailto:"].includes(new URL(url).protocol);
	} catch {
		return false;
	}
}
