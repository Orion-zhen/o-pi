import { isMcpInputSchemaDeclarable, type Tool as McpTool } from "@earendil-works/pi-mcp";
import type { McpServerEntry, McpExposure } from "./types.ts";
import type { McpServerConnection } from "./client/connection.ts";
import { getMcpToolExposure } from "./validate.ts";

export interface McpServer {
	entry: McpServerEntry;
	exposures: Set<McpExposure>;
	connection?: McpServerConnection;
	ready?: Promise<void>;
	startupError?: string;
}
export type StartedServer = McpServer & { connection: McpServerConnection };

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function isEnabled(server: Pick<McpServer, "entry">): boolean {
	return server.entry.config.enabled !== false;
}

export function exposureOf(entry: McpServerEntry): McpExposure {
	return entry.config.exposure ?? "codemode";
}

export function configuredExposures(entry: McpServerEntry): Set<McpExposure> {
	return new Set([exposureOf(entry), ...Object.values(entry.config.toolExposure ?? {})]);
}

export function isDemoted(entry: McpServerEntry, tool: McpTool): boolean {
	return getMcpToolExposure(entry.config, tool.name) === "direct" && !isMcpInputSchemaDeclarable(tool.inputSchema);
}
export function describeState(server: McpServer): string {
	const connection = server.connection;
	if (!connection) return server.startupError ?? "starting";
	const { status } = connection;
	switch (status.state) {
		case "needs-auth":
			return "needs sign-in";
		case "failed":
			return `failed: ${status.error.split("\n", 1)[0]}`;
		case "connected": {
			const { tools, hasResources } = connection;
			return `connected · ${tools.length} tool${tools.length === 1 ? "" : "s"}${hasResources ? " · resources" : ""}`;
		}
		case "connecting":
			return "connecting…";
		default:
			return status.state;
	}
}

export function reconnect(server: StartedServer) {
	const attempt = server.connection.reconnect();
	server.ready = attempt.catch(() => {});
	return attempt;
}

export async function waitForNamespace(server: McpServer, cancel: AbortSignal, lifetime: AbortSignal) {
	const timeout = AbortSignal.timeout(60_000);
	await waitForServers([server], AbortSignal.any([cancel, lifetime, timeout]));
	cancel.throwIfAborted();
	lifetime.throwIfAborted();
	if (timeout.aborted) throw new Error(`MCP server "${server.entry.name}" is still connecting after 60s`);
	if (server.connection?.state !== "connected") throw new Error(`MCP server "${server.entry.name}": ${describeState(server)}`);
}

export async function waitForServers(servers: McpServer[], signal: AbortSignal) {
	while (servers.length && !signal.aborted) {
		const ready = servers.map(s => s.ready);
		const stopped = Promise.withResolvers<void>();
		const stop = () => stopped.resolve();
		signal.addEventListener("abort", stop, { once: true });
		try { await Promise.race([Promise.all(ready), stopped.promise]); }
		finally { signal.removeEventListener("abort", stop); }
		if (servers.every((s, i) => s.ready === ready[i])) break;
	}
}
