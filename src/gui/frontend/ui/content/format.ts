import { remoteLocation } from "../../../../harness/remote-workspaces/connections/target.ts";

export function workspaceLabel(cwd: string): string {
	const remote = remoteLocation(cwd);
	if (remote) return `${remote.authority}:${remote.path.split("/").filter(Boolean).at(-1) ?? "/"}`;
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
