import { errorMessage } from "./server.ts";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
	type AuthProvider,
	type CallToolResult,
	JSON_RPC_ERROR_CODES,
	type ListResourcesResult,
	type ListResourceTemplatesResult,
	McpAuthRequiredError,
	McpClient,
	McpError,
	McpHttpError,
	McpInitializeRejectedError,
	type McpProtocolMode,
	type McpRequestOptions,
	McpSessionExpiredError,
	McpTimeoutError,
	type Tool as McpTool,
	type McpTransport,
	type ReadResourceResult,
	type Resource,
	type ResourceTemplate,
	STATELESS_PROTOCOL_VERSION,
	StdioTransport,
	StreamableHttpTransport,
} from "@earendil-works/pi-mcp";
import {
	type McpAuthProvider,
	McpOAuthAuthorizationRequiredError,
	type McpOAuthSettings,
	type OAuthChallenge,
} from "@earendil-works/pi-mcp/oauth";
import { PI_BASELINE_VERSION as VERSION } from "../../model-services/version.ts";
import { resolveConfigValueOrThrow, resolveHeadersOrThrow } from "../../model-services/resolve-value.ts";
import { sliceTail } from "../../codemode/text.ts";
import type { McpServerEntry } from "./types.ts";
import type { McpServerLog } from "./log.ts";
import { createMcpAuthProvider, type McpOAuthCredentialStore } from "./oauth.ts";
import type { McpResourceServer } from "./resources.ts";
import type { McpToolCaller } from "./definition.ts";

export { McpServerLog } from "./log.ts";
export { McpOAuthCredentialStore, signInMcpServer } from "./oauth.ts";

const DEFAULT_TIMEOUT_SECONDS = 60;
const STDERR_TAIL_CHARS = 2_000;
const CONNECT_RETRY_DELAYS_MS = [250, 1_000];
const LISTEN_RETRY_DELAYS_MS = [1_000, 5_000, 30_000];
const RESTART_CONNECT_TIMEOUT_MS = 10_000;

type ServerState = "connecting" | "connected" | "disconnected" | "needs-auth" | "failed" | "closed";

export type McpTransportFactory = (
	entry: McpServerEntry,
	cwd: string,
	authProvider: AuthProvider | undefined,
) => McpTransport;

function isTransientError(error: unknown): boolean {
	if (error instanceof McpHttpError) {
		return error.status === 408 || error.status === 429 || (error.status >= 500 && error.status !== 501);
	}
	return error instanceof TypeError;
}

function signInRequiredMessage(entry: McpServerEntry): string {
	const provider = "url" in entry.config ? entry.config.auth?.provider : undefined;
	return `MCP server "${entry.name}" requires sign-in. Run ${provider ? `/login ${provider}` : "/mcp"} to sign in.`;
}

function usesOAuth(entry: McpServerEntry): boolean {
	const { config } = entry;
	if (!("url" in config) || config.auth) return false;
	return !Object.keys(config.headers ?? {}).some((header) => header.toLowerCase() === "authorization");
}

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
	const { config, name } = entry;
	if ("url" in config) {
		const headers = resolveHeadersOrThrow(config.headers, `MCP server "${name}"`);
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

async function withoutTemplates<T>(list: () => Promise<T>, empty: T): Promise<T> {
	try {
		return await list();
	} catch (error) {
		if (error instanceof McpError && error.code === JSON_RPC_ERROR_CODES.methodNotFound) return empty;
		throw error;
	}
}

function listTemplates(client: McpClient, options: McpRequestOptions = {}): Promise<ResourceTemplate[]> {
	return withoutTemplates(() => client.listResourceTemplates(options), []);
}

export class McpServerConnection implements McpToolCaller, McpResourceServer {
	readonly entry: McpServerEntry;
	readonly credentials: McpOAuthCredentialStore;
	state: ServerState = "connecting";
	error: string | undefined;
	tools: McpTool[] = [];
	hasResources = false;
	instructions: string | undefined;
	challenge: OAuthChallenge | undefined;
	private client: McpClient | undefined;
	private opening: Promise<McpClient> | undefined;
	private readonly inFlight = new Map<McpClient, number>();
	private readonly shutdown = new AbortController();
	private stderrTail: string | undefined;
	private readonly cwd: string;
	private readonly createTransport: McpTransportFactory;
	private readonly authProvider: McpAuthProvider | undefined;
	private readonly onTools: (connection: McpServerConnection) => void;
	private readonly onChange: ((connection: McpServerConnection) => void) | undefined;
	private readonly log: McpServerLog | undefined;

	constructor(options: {
		entry: McpServerEntry;
		cwd: string;
		createTransport: McpTransportFactory;
		credentials: McpOAuthCredentialStore;
		providerToken?: (provider: string) => Promise<string | undefined>;
		onTools: (connection: McpServerConnection) => void;
		onChange?: (connection: McpServerConnection) => void;
		log?: McpServerLog;
	}) {
		this.entry = options.entry;
		this.credentials = options.credentials;
		this.cwd = options.cwd;
		this.createTransport = options.createTransport;
		this.onTools = options.onTools;
		this.onChange = options.onChange;
		this.log = options.log;
		const url = this.oauthUrl;
		const provider = "url" in this.entry.config ? this.entry.config.auth?.provider : undefined;
		this.authProvider = url
			? createMcpAuthProvider({
					serverUrl: url,
					store: options.credentials.forServer(this.entry.name, url),
					settings: () => this.oauthSettings(),
					onChallenge: (challenge) => {
						this.challenge = challenge;
					},
				})
			: provider
				? { token: async () => options.providerToken?.(provider), settled: async () => {} }
				: undefined;
	}

	get name(): string {
		return this.entry.name;
	}

	private get closed(): boolean {
		return this.shutdown.signal.aborted;
	}

	get timeoutMs(): number {
		return (this.entry.config.timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
	}

	get oauthUrl(): string | undefined {
		return usesOAuth(this.entry) && "url" in this.entry.config ? this.entry.config.url : undefined;
	}

	oauthSettings(): McpOAuthSettings {
		const oauth = "url" in this.entry.config ? this.entry.config.oauth : undefined;
		if (!oauth) return {};
		return {
			...(oauth.clientId !== undefined && { clientId: oauth.clientId }),
			...(oauth.callbackPort !== undefined && { callbackPort: oauth.callbackPort }),
			...(oauth.callbackUrl !== undefined && { callbackUrl: oauth.callbackUrl }),
			...(oauth.scope !== undefined && { scope: oauth.scope }),
			...(oauth.clientName !== undefined && { clientName: oauth.clientName }),
			...(oauth.clientRegistration !== undefined && { clientRegistration: oauth.clientRegistration }),
			...(oauth.clientSecret !== undefined && { clientSecret: resolveConfigValueOrThrow(oauth.clientSecret, `MCP server "${this.entry.name}" oauth.clientSecret`) }),
			...(oauth.authServerMetadataUrl !== undefined && { authServerMetadataUrl: new URL(oauth.authServerMetadataUrl) }),
		};
	}

	getClient(): Promise<McpClient> {
		if (this.closed) return Promise.reject(new Error(`MCP server "${this.entry.name}" is shut down`));
		if (this.client?.connectionState === "connected") return Promise.resolve(this.client);
		this.opening ??= this.open().finally(() => {
			this.opening = undefined;
		});
		return this.opening;
	}

	callTool(name: string, args: Record<string, unknown>, options: McpRequestOptions): Promise<CallToolResult> {
		return this.withClient((client) => client.callTool(name, args, options));
	}

	readResource(uri: string, options: McpRequestOptions): Promise<ReadResourceResult> {
		return this.withClient((client) => client.readResource(uri, options), true);
	}

	resourcesPage(cursor: string | undefined, options: McpRequestOptions): Promise<ListResourcesResult> {
		return this.withClient((client) => client.listResourcesPage(cursor, options), true);
	}

	resourceTemplatesPage(cursor: string | undefined, options: McpRequestOptions): Promise<ListResourceTemplatesResult> {
		return this.withClient(
			(client) =>
				withoutTemplates(() => client.listResourceTemplatesPage(cursor, options), { resourceTemplates: [] }),
			true,
		);
	}

	allResources(options: McpRequestOptions): Promise<Resource[]> {
		return this.withClient((client) => client.listResources(options), true);
	}

	allResourceTemplates(options: McpRequestOptions): Promise<ResourceTemplate[]> {
		return this.withClient((client) => listTemplates(client, options), true);
	}

	private async withClient<T>(run: (client: McpClient) => Promise<T>, readOnly = false): Promise<T> {
		for (let attempt = 1; ; attempt++) {
			const client = await this.getClient();
			const count = () => this.inFlight.get(client) ?? 0;
			this.inFlight.set(client, count() + 1);
			try {
				return await run(client);
			} catch (error) {
				if (readOnly && attempt === 1 && error instanceof McpHttpError && isTransientError(error)) {
					await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_DELAYS_MS[0]));
					continue;
				}
				if (error instanceof McpSessionExpiredError && attempt === 1) {
					// 等同一旧会话上的并发请求分别收到过期响应，再释放旧连接。
					if (this.client === client) this.client = undefined;
					continue;
				}
				if (!this.needsSignIn(error)) throw error;
				await this.dropClient(client);
				this.markNeedsAuth();
				throw new Error(signInRequiredMessage(this.entry));
			} finally {
				const remaining = count() - 1;
				if (remaining) this.inFlight.set(client, remaining);
				else {
					this.inFlight.delete(client);
					if (client !== this.client && client.connectionState === "connected") await this.dropClient(client);
				}
			}
		}
	}

	async reconnect(): Promise<void> {
		await this.opening?.catch(() => undefined);
		if (this.client) await this.dropClient(this.client);
		await this.getClient();
	}

	async signOut(url: string): Promise<boolean> {
		await this.opening?.catch(() => undefined);
		if (this.client) await this.dropClient(this.client);
		await this.authProvider?.settled();
		const removed = this.credentials.remove(this.name, url);
		if (!this.closed) this.markNeedsAuth();
		return removed;
	}

	private needsSignIn(error: unknown): boolean {
		return (
			error instanceof McpOAuthAuthorizationRequiredError ||
			(this.authProvider !== undefined && error instanceof McpAuthRequiredError)
		);
	}

	private markNeedsAuth(): void {
		this.state = "needs-auth";
		this.error = undefined;
		this.changed();
	}

	private changed(): void {
		this.onChange?.(this);
	}

	private async dropClient(client: McpClient): Promise<void> {
		if (this.client === client) this.client = undefined;
		await client.close().catch(() => undefined);
	}

	private async open(): Promise<McpClient> {
		this.state = "connecting";
		this.changed();
		const retries = "url" in this.entry.config ? CONNECT_RETRY_DELAYS_MS : [];
		const configured = this.entry.config.protocol;
		let protocol: McpProtocolMode = configured ?? "auto";
		let rejected: McpInitializeRejectedError | undefined;
		for (let attempt = 0; ; ) {
			this.stderrTail = undefined;
			try {
				return await this.connectOnce(protocol, rejected ? RESTART_CONNECT_TIMEOUT_MS : undefined);
			} catch (error) {
				const restart =
					configured === undefined &&
					!rejected &&
					!("url" in this.entry.config) &&
					error instanceof McpInitializeRejectedError &&
					!(error.discoverError instanceof McpTimeoutError);
				if (restart && !this.closed) {
					rejected = error;
					protocol = STATELESS_PROTOCOL_VERSION;
					continue;
				}
				const reported = rejected ?? error;
				const delay = retries[attempt++];
				if (this.closed || delay === undefined || !isTransientError(error)) {
					throw this.connectFailed(reported);
				}
				await sleep(delay, undefined, { signal: this.shutdown.signal }).catch(() => undefined);
				if (this.closed) throw this.connectFailed(reported);
			}
		}
	}

	private async connectOnce(protocol: McpProtocolMode, connectTimeoutMs?: number): Promise<McpClient> {
		const log = this.log;
		const client = new McpClient({
			name: "pi",
			version: VERSION,
			protocol,
			requestTimeoutMs: this.timeoutMs,
			...(connectTimeoutMs === undefined ? {} : { connectTimeoutMs: Math.min(connectTimeoutMs, this.timeoutMs) }),
			roots: [{ uri: pathToFileURL(this.cwd).href, name: basename(this.cwd) }],
			...(log ? { logLevel: "info" as const } : {}),
		});
		if (log) client.onNotification("notifications/message", (params) => log.write(this.entry.name, params));

		let closing: Promise<void> | undefined;
		const closeClient = () => {
			closing ??= client.close().catch(() => undefined);
			return closing;
		};
		this.shutdown.signal.addEventListener("abort", closeClient, { once: true });
		let transport: McpTransport | undefined;
		try {
			transport = this.createTransport(this.entry, this.cwd, this.authProvider);
			await client.connect(transport);
			client.onNotification("notifications/tools/list_changed", () => {
				void this.refreshTools(client);
			});
			const stdio = transport instanceof StdioTransport ? transport : undefined;
			client.onClose(() => this.handleClientClose(client, stdio));

			const tools = client.serverCapabilities?.tools ? await client.listTools() : [];
			if (this.closed) throw new Error("shut down while connecting");
			if (client.connectionState !== "connected") throw new Error("connection closed during setup");
			this.client = client;
			this.tools = tools;
			this.hasResources = client.serverCapabilities?.resources !== undefined;
			this.instructions = client.instructions?.trim() || undefined;
			this.state = "connected";
			this.error = undefined;
			this.onTools(this);
			this.changed();
			if (client.protocolVersion === STATELESS_PROTOCOL_VERSION && client.serverCapabilities?.tools?.listChanged) {
				void this.watchToolChanges(client);
			}
			return client;
		} catch (error) {
			await closeClient();
			if (transport instanceof StdioTransport) {
				this.stderrTail = sliceTail(transport.stderr.trim(), STDERR_TAIL_CHARS) || undefined;
			}
			throw error;
		} finally {
			this.shutdown.signal.removeEventListener("abort", closeClient);
		}
	}

	private connectFailed(error: unknown): Error {
		if (this.needsSignIn(error) && !this.closed) {
			this.markNeedsAuth();
			return new Error(signInRequiredMessage(this.entry));
		}
		this.state = this.closed ? "closed" : "failed";
		this.error = this.stderrTail ? `${errorMessage(error)}\n${this.stderrTail}` : errorMessage(error);
		this.changed();
		return new Error(`MCP server "${this.entry.name}" failed to connect: ${this.error}`);
	}

	private handleClientClose(client: McpClient, stdio: StdioTransport | undefined): void {
		if (this.client !== client || this.closed) return;
		this.client = undefined;
		this.state = "disconnected";
		const stderr = stdio ? sliceTail(stdio.stderr.trim(), STDERR_TAIL_CHARS) : undefined;
		this.error = stderr ? `Connection closed\n${stderr}` : "Connection closed";
		this.changed();
	}

	private async watchToolChanges(client: McpClient): Promise<void> {
		const current = () => this.client === client && !this.closed && client.connectionState === "connected";
		const lastDelay = LISTEN_RETRY_DELAYS_MS[LISTEN_RETRY_DELAYS_MS.length - 1] ?? 0;
		let ends = 0;
		for (let opened = 0; current(); opened++) {
			const openedAt = Date.now();
			try {
				const subscription = await client.listen({ toolsListChanged: true }, { signal: this.shutdown.signal });
				if (!subscription.notifications.toolsListChanged) {
					subscription.close();
					return;
				}
				if (opened > 0) void this.refreshTools(client);
				await subscription.closed;
			} catch {
				// 订阅中断时按下方的有限退避间隔重新监听。
			}
			ends = Date.now() - openedAt > lastDelay ? 1 : ends + 1;
			const delay = LISTEN_RETRY_DELAYS_MS[ends - 1];
			if (delay === undefined || !current()) return;
			await sleep(delay, undefined, { signal: this.shutdown.signal }).catch(() => undefined);
		}
	}

	private refreshId = 0;
	private async refreshTools(client: McpClient): Promise<void> {
		if (client !== this.client) return;
		const id = ++this.refreshId;
		const current = () => this.client === client && id === this.refreshId && !this.closed;
		try {
			const tools = await client.listTools();
			if (!current()) return;
			this.tools = tools;
			this.onTools(this);
		} catch (error) {
			if (!current()) return;
			this.error = `Failed to refresh tools: ${errorMessage(error)}`;
		}
		this.changed();
	}

	async close(): Promise<void> {
		this.shutdown.abort();
		this.state = "closed";
		this.changed();
		const client = this.client;
		this.client = undefined;
		const clients = new Set(this.inFlight.keys());
		if (client) clients.add(client);
		await Promise.allSettled([this.opening, ...Array.from(clients, client => client.close())]);

		await this.authProvider?.settled();
	}
}
