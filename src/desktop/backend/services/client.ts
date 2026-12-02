import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { AgentProcess, HostServices } from "../../../harness/runtime/host-services.ts";
import type { ProcessCommand, ProcessEvent, ServiceCall, ServiceReply, ServiceRequest, SocketOptions } from "./contract.ts";

export type OpenWebSocket = (url: string, options: SocketOptions) => Promise<Electron.MessagePortMain>;

export function openServiceChannel(port: Electron.MessagePortMain): { openWebSocket: OpenWebSocket; host: HostServices } {
	let nextId = 0;
	let closed = false;
	const pending = new Map<number, { resolve: (value: string | Electron.MessagePortMain) => void; reject: (error: unknown) => void }>();
	port.on("message", ({ data, ports }: Electron.MessageEvent) => {
		const reply = data as ServiceReply;
		const operation = pending.get(reply.id);
		if (reply.kind === "error") operation?.reject(new Error(reply.message));
		else if (reply.kind === "proxy") operation?.resolve(reply.value);
		else if (ports[0]) operation?.resolve(ports[0]);
		else operation?.reject(new Error("Desktop service port missing"));
	});
	port.once("close", () => {
		closed = true;
		for (const task of pending.values()) task.reject(new Error("Desktop services closed"));
		pending.clear();
	});
	port.start();
	function requestService(request: Extract<ServiceRequest, { kind: "proxy" }>, signal?: AbortSignal): Promise<string>;
	function requestService(request: Exclude<ServiceRequest, { kind: "proxy" }>): Promise<Electron.MessagePortMain>;
	async function requestService(request: ServiceRequest, signal?: AbortSignal): Promise<string | Electron.MessagePortMain> {
		signal?.throwIfAborted();
		if (closed) throw new Error("Desktop services closed");
		const id = nextId++;
		const abort = () => pending.get(id)?.reject(signal?.reason);
		try {
			return await new Promise<string | Electron.MessagePortMain>((resolve, reject) => {
				pending.set(id, { resolve, reject });
				signal?.addEventListener("abort", abort, { once: true });
				port.postMessage({ id, request } satisfies ServiceCall);
			});
		} finally {
			pending.delete(id);
			signal?.removeEventListener("abort", abort);
		}
	}
	return { openWebSocket: (url, options) => requestService({ kind: "websocket", url, options }), host: {
		spawnAgent: (args, cwd, env) => new RemoteProcess(requestService({ kind: "spawn", args, cwd, env })),
		resolveProxy: async (url, signal) => systemProxyUrl(await requestService({ kind: "proxy", url }, signal)),
	} };
}

/** 只使用 PAC 的首选路由，不在失败时擅自直连。 */
function systemProxyUrl(result: string): string | undefined {
	const [first = ""] = result.split(";", 1);
	const route = first.trim();
	if (route === "DIRECT") return undefined;
	const match = /^(PROXY|HTTPS|SOCKS5|SOCKS)\s+(\S+)$/.exec(route);
	if (!match) throw new Error(`Unsupported system proxy route: ${route}`);
	const protocol = match[1] === "PROXY" ? "http" : match[1] === "HTTPS" ? "https" : "socks5";
	return new URL(`${protocol}://${match[2]}`).href;
}

class RemoteProcess extends EventEmitter implements AgentProcess {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	exitCode: number | null = null;
	constructor(private readonly port: Promise<Electron.MessagePortMain>) {
		super();
		void port.then((channel) => {
			channel.on("message", ({ data }: Electron.MessageEvent) => {
				const event = data as ProcessEvent;
				if (event.kind === "stdout" || event.kind === "stderr") this[event.kind].write(event.data);
				else if (event.kind === "exit") this.finish(event.code);
			});
			channel.once("close", () => {
				if (this.exitCode === null) {
					this.emit("error", new Error("Desktop child process service closed"));
					this.finish(1);
				}
			});
			channel.start();
		}, (error: unknown) => { this.emit("error", error); this.finish(1); });
	}
	kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
		if (this.exitCode !== null) return false;
		void this.port.then((port) => port.postMessage({ kind: "kill", signal } satisfies ProcessCommand), () => {});
		return true;
	}
	private finish(code: number): void {
		if (this.exitCode !== null) return;
		this.exitCode = code;
		this.stdout.end();
		this.stderr.end();
		this.emit("close", code);
	}
}
