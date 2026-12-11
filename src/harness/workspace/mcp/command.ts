import type { McpContext } from "./session.ts";
import { McpSignInCancelledError } from "@earendil-works/pi-mcp/oauth";
import type { McpOAuthCredentialStore } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import { describeState, errorMessage, type McpServer } from "./server.ts";

const actions = ["login", "logout", "reconnect"];
const eligible = (s: McpServer, action: string) => action === "reconnect" ? !!s.connection : !!s.connection?.oauthUrl;

export function completeMcp(servers: McpServer[], prefix: string) {
	const [action, name, ...rest] = prefix.trimStart().split(/\s+/);
	if (rest.length) return null;
	if (name === undefined) return actions.filter(s => s.startsWith(action ?? "")).map(s => ({ value: `${s} `, label: s }));
	if (!action || !actions.includes(action)) return null;
	const matches = servers.filter(s => eligible(s, action) && s.entry.name.startsWith(name)).map(s => ({ value: `${action} ${s.entry.name}`, label: s.entry.name, description: describeState(s) }));
	return matches.length ? matches : null;
}

export async function manageMcp(servers: McpServer[], args: string, ui: McpContext["ui"], signal: AbortSignal, credentials: () => McpOAuthCredentialStore, openUrl: (url: string) => void) {
	const [action, name, ...extra] = args.trim().split(/\s+/);
	if (!action || !actions.includes(action) || extra.length) {
		ui.notify("Usage: /mcp, /mcp login [server], /mcp logout [server], /mcp reconnect [server]", "warning");
		return;
	}
	await Promise.all(servers.map(s => s.ready));
	if (signal.aborted) return;
	const candidates = servers.filter(s => eligible(s, action));
	const preferred = candidates.filter(s => action === "reconnect" ? ["failed", "disconnected"].includes(s.connection?.state ?? "") : s.connection?.state === "needs-auth");
	let server = name ? servers.find(s => s.entry.name === name) : candidates.length === 1 ? candidates[0] : preferred.length === 1 ? preferred[0] : undefined;
	if (!server && !name && candidates.length) {
		const selected = await ui.select("MCP server", candidates.map(s => s.entry.name));
		if (!selected) return;
		server = candidates.find(s => s.entry.name === selected);
	}
	const connection = server?.connection;
	if (!server || !connection || !eligible(server, action)) {
		ui.notify(name && !server ? `No MCP server named "${name}".` : action === "reconnect" ? "No enabled MCP server to reconnect." : "No enabled MCP server uses OAuth. Only HTTP servers without an Authorization header do.", name ? "error" : "info");
		return;
	}
	const label = server.entry.name;
	try {
		if (action === "reconnect") {
			const ready = connection.reconnect();
			server.ready = ready.catch(() => {});
			await ready;
			if (!signal.aborted) ui.notify(`Reconnected to MCP server "${label}" (${describeState(server)}).`, "info");
			return;
		}
		const url = connection.oauthUrl;
		if (!url) return;
		if (action === "logout") {
			const removed = credentials().remove(label, url);
			await connection.signOut();
			if (!signal.aborted) ui.notify(removed ? `Signed out of MCP server "${label}".` : `No stored credentials for MCP server "${label}".`, "info");
			return;
		}
		const { signInMcpServer } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js");
		await signInMcpServer({ serverUrl: url, settings: connection.oauthSettings(), store: credentials().forServer(label, url), ...(connection.challenge && { challenge: connection.challenge }), signal, prompt: {
			showAuthorizationUrl(url) { ui.notify(`Sign in to MCP server "${label}" in your browser:\n${url.href}`, "info"); openUrl(url.href); },
			promptForRedirectUrl: signal => ui.input(`Waiting for sign-in to "${label}". If the browser cannot reach this machine, paste the URL it was redirected to.`, "http://127.0.0.1:.../callback?code=...", { signal }),
		} });
		connection.challenge = undefined;
		try { await connection.reconnect(); } catch (error) { throw new Error(`Signed in, but ${errorMessage(error)}`); }
		if (!signal.aborted) ui.notify(`Signed in to MCP server "${label}" (${connection.tools.length} tools).`, "info");
	} catch (error) {
		if (!signal.aborted) ui.notify(error instanceof McpSignInCancelledError ? "Sign-in cancelled." : errorMessage(error), error instanceof McpSignInCancelledError ? "info" : "error");
	}
}
