import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { StdioTransport, StreamableHttpTransport, type AuthProvider, type McpTransport } from "@earendil-works/pi-mcp";
import { resolveConfigValueOrThrow, resolveHeadersOrThrow } from "../../../config/resolve-value.ts";
import type { McpServerEntry } from "../types.ts";

function expandHome(value: string): string {
	if (value === "~") return homedir();
	if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) {
		return join(homedir(), value.slice(2));
	}
	return value;
}

export function createDefaultTransport(
	entry: McpServerEntry,
	cwd: string,
	authProvider: AuthProvider | undefined,
): McpTransport {
	if (entry.kind === "remote") throw new Error(`MCP server "${entry.name}" requires its workspace worker`);
	const { kind, config, name } = entry;
	if (kind === "http") {
		const headers = resolveHeadersOrThrow(config.headers, `MCP server "${name}"`);
		if (headers) {
			try { new Headers(headers); }
			catch { throw new Error(`MCP server "${name}" has invalid HTTP headers`); }
		}
		return new StreamableHttpTransport({
			url: config.url,
			...(headers && { headers }),
			...(authProvider && { authProvider }),
		});
	}
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(config.env ?? {})) {
		env[key] = resolveConfigValueOrThrow(value, `MCP server "${name}" env "${key}"`);
	}
	return new StdioTransport({
		command: expandHome(config.command),
		...(config.args && { args: config.args.map(expandHome) }),
		cwd: resolve(cwd, expandHome(config.cwd ?? ".")),
		env,
		stderr: "pipe",
	});
}
