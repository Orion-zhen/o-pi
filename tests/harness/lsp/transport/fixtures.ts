import net, { type Socket } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { StreamMessageReader, type Message } from "vscode-jsonrpc/node";

import { LocalFileTools } from "../../../../src/harness/file-tools/pi/local-tools.ts";
import { executeFile } from "../../../helpers/file-invocation.ts";
import { LspManager } from "../../../../src/harness/lsp/manager/manager.ts";
import { deferred } from "../../../helpers/async.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

interface JsonRpcMessage extends Message {
	method?: string;
	id?: number;
	params?: unknown;
	result?: unknown;
	error?: { code: number; message: string };
}

type MessageHandler = (message: JsonRpcMessage, socket: Socket) => void;

interface ProtocolServerOptions {
	readonly capabilities?: Record<string, unknown>;
	readonly routes?: Readonly<Record<string, MessageHandler>>;
	readonly onInitialized?: MessageHandler;
	readonly onMessage?: MessageHandler;
}

export interface FakeServer {
	readonly port: number;
	readonly connections: number;
	readonly methods: string[];
	readonly messages: JsonRpcMessage[];
	readonly cancelled: Promise<void>;
	close(): Promise<void>;
}

interface TransportFixture {
	workspace: string;
	configDir: string;
	manager: LspManager | undefined;
	fakeServers: FakeServer[];
}

export function useTransportFixture(): TransportFixture {
	const workspaceTemp = useTempDir("o-pi-lsp-transport-workspace-");
	const configTemp = useTempDir("o-pi-lsp-transport-config-");
	const fixture: TransportFixture = { workspace: "", configDir: "", manager: undefined, fakeServers: [] };
	preserveEnv("PI_CODING_AGENT_DIR");
	beforeEach(async () => {
		process.env.PI_CODING_AGENT_DIR = configTemp.path;
		fixture.workspace = workspaceTemp.path;
		fixture.configDir = path.join(configTemp.path, "configs");
		await mkdir(fixture.configDir);
	});
	afterEach(async () => {
		await fixture.manager?.reload();
		fixture.manager = undefined;
		await Promise.all(fixture.fakeServers.map(fake => fake.close()));
		fixture.fakeServers = [];
		vi.restoreAllMocks();
	});
	return fixture;
}

export function diagnostic(message: string, line: number): Record<string, unknown> {
	return {
		severity: 1,
		range: { start: { line, character: 0 }, end: { line, character: 1 } },
		message,
		source: "fake",
	};
}

export async function prepareSymbolSearch(manager: LspManager, cwd: string) {
	await writeFile(path.join(cwd, "target.ts"), "function target() {}\n");
	return async (signal?: AbortSignal) => {
		const host = new LocalFileTools(manager);
		try {
			return await executeFile(["grep", { path: ["target.ts"], query: "Target" }], {
				host, cwd, sessionId: "search", ...(signal && { signal }),
			});
		} finally { host.dispose(); }
	};
}

export function tcpServer(fake: FakeServer, languages: Record<string, string> = { typescript: "*.ts" }) {
	return { tcp: { host: "127.0.0.1", port: fake.port }, languages };
}

export function createManager(fixture: TransportFixture, fake: FakeServer, overrides: Record<string, unknown> = {}) {
	return configuredManager(fixture, { servers: { tcp: tcpServer(fake) }, ...overrides });
}

export async function configuredManager(fixture: TransportFixture, config: Record<string, unknown>) {
	await writeConfig(fixture, config);
	return fixture.manager = new LspManager();
}

export async function writeConfig(fixture: TransportFixture, config: Record<string, unknown>): Promise<void> {
	const file = path.join(fixture.configDir, "lsp.jsonc");
	await writeFile(file, JSON.stringify({ startup_timeout_ms: 500, request_timeout_ms: 500, ...config }));
}

export function createProtocolServer(fixture: Pick<TransportFixture, "fakeServers">, options: ProtocolServerOptions): Promise<FakeServer> {
	return createFakeServer(fixture, (message, socket) => {
		if (message.method === "initialize") {
			send(socket, { id: message.id, result: { capabilities: options.capabilities ?? {} } });
			return;
		}
		if (message.method === "initialized") options.onInitialized?.(message, socket);
		if (message.method !== undefined) options.routes?.[message.method]?.(message, socket);
		options.onMessage?.(message, socket);
	});
}

export function createWorkspaceSymbolServer(fixture: TransportFixture, handler: MessageHandler): Promise<FakeServer> {
	return createProtocolServer(fixture, {
		capabilities: { workspaceSymbolProvider: true }, routes: { "workspace/symbol": handler },
	});
}

export async function createFakeServer(fixture: Pick<TransportFixture, "fakeServers">, handler: MessageHandler): Promise<FakeServer> {
	const methods: string[] = [];
	const messages: JsonRpcMessage[] = [];
	const sockets = new Set<Socket>();
	const cancelled = deferred<void>();
	let connections = 0;
	const server = net.createServer((socket) => {
		connections += 1;
		sockets.add(socket);
		const reader = new StreamMessageReader(socket);
		reader.onError((error) => { throw error; });
		reader.listen((message: JsonRpcMessage) => {
			messages.push(message);
			if (message.method !== undefined) methods.push(message.method);
			if (message.method === "$/cancelRequest") cancelled.resolve();
			if (message.method === "shutdown") {
				send(socket, { id: message.id, result: null });
			} else if (message.method === "exit") {
				socket.end();
			} else {
				handler(message, socket);
			}
		});
		socket.once("close", () => {
			reader.dispose();
			sockets.delete(socket);
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("fake server did not bind a TCP port");
	const fake: FakeServer = {
		port: address.port, get connections() { return connections; }, methods, messages, cancelled: cancelled.promise,
		async close() {
			for (const socket of sockets) socket.destroy();
			if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
		},
	};
	fixture.fakeServers.push(fake);
	return fake;
}

export function send(socket: Socket, message: Record<string, unknown>): void {
	const body = JSON.stringify({ jsonrpc: "2.0", ...message });
	socket.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
}
