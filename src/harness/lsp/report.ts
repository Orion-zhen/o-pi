import path from "node:path";
import { normalizeLogicalPath } from "../filesystem/kernel/access-policy.ts";
import type { LspManager } from "./manager/manager.ts";

export type LspQuery = ["status"] | ["diagnostics", path: string | null];
export interface LspReport { text: string; level: "info" | "error" }

export async function lspReport(manager: LspManager, root: string, query: LspQuery): Promise<LspReport> {
	if (query[0] === "status") return { text: formatStatus(await manager.status(root)), level: "info" };
	const target = query[1];
	const relative = target === null ? undefined : normalizeLogicalPath(path.relative(root, path.resolve(root, target)), path);
	const entries = await manager.knownDiagnostics(root, relative);
	return { text: formatDiagnostics(entries), level: entries.some(entry => entry.items.some(item => item.severity === "error")) ? "error" : "info" };
}

function formatStatus(status: Awaited<ReturnType<LspManager["status"]>>): string {
	const lines = [
		`LSP ${status.enabled ? "enabled" : "disabled"}`,
		`config: ${status.config_path}`,
	];
	if (status.last_error !== undefined) lines.push(`last error: ${status.last_error}`);
	if (status.servers.length === 0) {
		lines.push("servers: none started");
		return lines.join("\n");
	}
	lines.push("servers:");
	for (const server of status.servers) {
		lines.push(`  ${server.id} · ${server.status} · root ${server.root} · docs ${server.open_documents} · diagnostics ${server.diagnostics}`);
		if (server.last_error !== undefined) lines.push(`    last error: ${server.last_error}`);
	}
	return lines.join("\n");
}

function formatDiagnostics(entries: Array<{ path: string; items: Array<{ severity: string; line: number; column: number; message: string; code?: string; source?: string }> }>): string {
	if (entries.length === 0) return "LSP diagnostics: none known";
	const lines = ["LSP diagnostics:"];
	for (const entry of entries) {
		lines.push(`${entry.path}: ${entry.items.length}`);
		for (const item of entry.items) {
			const suffix = [item.code, item.source].filter((value): value is string => value !== undefined).join(" ");
			lines.push(`  ${item.severity} ${item.line}:${item.column} ${item.message}${suffix.length > 0 ? ` (${suffix})` : ""}`);
		}
	}
	return lines.join("\n");
}
