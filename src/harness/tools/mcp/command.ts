import type { McpContext } from "./session.ts";
import { McpSignInCancelledError } from "@earendil-works/pi-mcp/oauth";
import { describeState, errorMessage, reconnect, waitForServers, type McpServer, type StartedServer } from "./server.ts";

const actions = ["login", "logout", "reconnect"] as const;
type Action = typeof actions[number];
type Candidate = { server: StartedServer } & ({ action: "reconnect" } | { action: "login" | "logout"; url: string });

function candidatesFor(servers: McpServer[], action: Action) {
	const candidates: Candidate[] = [];
	for (const server of servers.filter((s): s is StartedServer => !!s.connection)) {
		if (action === "reconnect") candidates.push({ server, action });
		else {
			const url = server.connection.oauthUrl;
			if (url) candidates.push({ server, action, url });
		}
	}
	return candidates;
}

export function completeMcp(servers: McpServer[], prefix: string) {
	const [word, name, ...rest] = prefix.trimStart().split(/\s+/);
	if (rest.length) return null;
	if (name === undefined) return actions.filter(s => s.startsWith(word ?? "")).map(s => ({ value: `${s} `, label: s }));
	const action = actions.find(a => a === word);
	if (!action) return null;
	const matches = candidatesFor(servers, action).filter(({ server }) => server.entry.name.startsWith(name))
		.map(({ server }) => ({ value: `${action} ${server.entry.name}`, label: server.entry.name, description: describeState(server) }));
	return matches.length ? matches : null;
}

export const isMcpLogin = (args: string) => /^login(?:\s|$)/.test(args.trim());

// 同一会话只有一个认证交互。新管理动作先结清旧登录，再操作连接和凭据。
export class McpCommands {
	private last = Promise.resolve();
	private login: AbortController | undefined;
	constructor(private servers: McpServer[], private ui: McpContext["ui"], private lifetime: AbortSignal,
		private openUrl: (url: string) => void) {}

	cancelLogin() { this.login?.abort(); }
	settle() { return this.last; }

	run(args: string) {
		this.cancelLogin();
		const controller = isMcpLogin(args) ? new AbortController() : undefined;
		this.login = controller;
		const signal = controller ? AbortSignal.any([controller.signal, this.lifetime]) : this.lifetime;
		const task = this.last.then(() => {
			if (!signal.aborted) return manageMcp(this.servers, args, this.ui, signal, this.openUrl);
		}).finally(() => { if (this.login === controller) this.login = undefined; });
		this.last = task.catch(() => {});
		return task;
	}
}

async function manageMcp(servers: McpServer[], args: string, ui: McpContext["ui"], signal: AbortSignal, openUrl: (url: string) => void) {
	const [word, name, ...extra] = args.trim().split(/\s+/);
	const action = actions.find(a => a === word);
	if (!action || extra.length) {
		ui.notify("Usage: /mcp, /mcp login [server], /mcp logout [server], /mcp reconnect [server]", "warning");
		return;
	}
	const requested = name ? servers.filter(s => s.entry.name === name) : servers;
	await waitForServers(requested, signal);
	if (signal.aborted) return;
	const candidates = candidatesFor(requested, action);
	if (!candidates.length) {
		ui.notify(name && !requested.length ? `No MCP server named "${name}".` : action === "reconnect" ? "No enabled MCP server to reconnect." : "No enabled MCP server uses OAuth. Only HTTP servers without an Authorization header do.", name ? "error" : "info");
		return;
	}
	const preferred = candidates.filter(({ server }) => {
		const { state } = server.connection;
		return action === "reconnect" ? state === "failed" || state === "disconnected" : state === "needs-auth";
	});
	let target = candidates.length === 1 ? candidates[0] : preferred.length === 1 ? preferred[0] : undefined;
	if (!target) {
		const selected = await ui.select("MCP server", candidates.map(({ server }) => server.entry.name), { signal });
		target = candidates.find(({ server }) => server.entry.name === selected);
		if (!target) return;
	}
	const { server } = target;
	const { connection } = server;
	const label = server.entry.name;
	try {
		if (target.action === "reconnect") {
			await reconnect(server);
			if (!signal.aborted) ui.notify(`Reconnected to MCP server "${label}" (${describeState(server)}).`, "info");
			return;
		}
		const { url } = target;
		if (target.action === "logout") {
			const removed = await connection.signOut(url);
			if (!signal.aborted) ui.notify(removed ? `Signed out of MCP server "${label}".` : `No stored credentials for MCP server "${label}".`, "info");
			return;
		}
		const { signInMcpServer } = await import("./client/connection.ts");
		await signInMcpServer({ serverUrl: url, settings: connection.oauthSettings(), store: connection.credentials.forServer(label, url), ...(connection.challenge && { challenge: connection.challenge }), signal, prompt: {
			showAuthorizationUrl(url) { ui.notify(`Sign in to MCP server "${label}" in your browser:\n${url.href}`, "info"); openUrl(url.href); },
			promptForRedirectUrl: signal => ui.input(`Waiting for sign-in to "${label}". If the browser cannot reach this machine, paste the URL it was redirected to.`, "http://127.0.0.1:.../callback?code=...", { signal }),
		} });
		if (signal.aborted) return;
		connection.challenge = undefined;
		try { await reconnect(server); } catch (error) { throw new Error(`Signed in, but ${errorMessage(error)}`); }
		if (!signal.aborted) ui.notify(`Signed in to MCP server "${label}" (${connection.tools.length} tools).`, "info");
	} catch (error) {
		if (!signal.aborted) ui.notify(error instanceof McpSignInCancelledError ? "Sign-in cancelled." : errorMessage(error), error instanceof McpSignInCancelledError ? "info" : "error");
	}
}
