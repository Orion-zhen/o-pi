import type { HostServices } from "../../../harness/platform/process/host-services.ts";
import type { ProcessEvent, ServiceCall, ServiceReply, ServiceRequest, SocketOptions } from "./contract.ts";

export type OpenWebSocket = (url: string, options: SocketOptions) => Promise<Electron.MessagePortMain>;
type ReplyEvent = { data: ServiceReply; ports: Electron.MessagePortMain[] };

export function servicePort({ ports: [port] }: Electron.MessageEvent): Electron.MessagePortMain {
	if (!port) throw new Error("Desktop service port missing");
	return port;
}

export function openServiceChannel(port: Electron.MessagePortMain): { openWebSocket: OpenWebSocket; host: HostServices } {
	let nextId = 0;
	let closed = false;
	const pending = new Map<number, PromiseWithResolvers<ReplyEvent>>();
	port.on("message", (event: ReplyEvent) => pending.get(event.data.id)?.resolve(event));
	port.once("close", () => {
		closed = true;
		for (const task of pending.values()) task.reject(new Error("Desktop services closed"));
	});
	port.start();
	function requestService(request: Extract<ServiceRequest, { kind: "proxy" }>, signal?: AbortSignal): Promise<string>;
	function requestService(request: Exclude<ServiceRequest, { kind: "proxy" }>): Promise<Electron.MessagePortMain>;
	async function requestService(request: ServiceRequest, signal?: AbortSignal): Promise<string | Electron.MessagePortMain> {
		signal?.throwIfAborted();
		if (closed) throw new Error("Desktop services closed");
		const id = nextId++;
		const task = Promise.withResolvers<ReplyEvent>();
		const abort = () => task.reject(signal?.reason);
		pending.set(id, task);
		signal?.addEventListener("abort", abort, { once: true });
		try {
			port.postMessage({ id, request } satisfies ServiceCall);
			const event = await task.promise;
			const reply = event.data;
			if (reply.kind === "error") throw new Error(reply.message);
			return reply.kind === "proxy" ? reply.value : servicePort(event);
		} finally {
			pending.delete(id);
			signal?.removeEventListener("abort", abort);
		}
	}
	const spawnAgent: HostServices["spawnAgent"] = (cwd, env, output) => {
		const fail = (error: Error) => { output.error(error); output.close(1); };
		const disconnected = () => fail(new Error("Desktop child process service closed"));
		const pendingPort = requestService({ kind: "spawn", cwd, env }).then(channel => {
			channel.once("close", disconnected);
			channel.on("message", ({ data }: { data: ProcessEvent }) => {
				if (data.kind !== "exit") return output[data.kind](data.data);
				channel.off("close", disconnected);
				output.close(data.code);
			});
			channel.start();
			return channel;
		}, fail);
		return signal => { void pendingPort.then(channel => channel?.postMessage(signal)); };
	};
	return {
		openWebSocket: (url, options) => requestService({ kind: "websocket", url, options }),
		host: { spawnAgent, resolveProxy: async (url, signal) => systemProxyUrl(await requestService({ kind: "proxy", url }, signal)) },
	};
}

/** 只使用 PAC 的首选路由，不在失败时擅自直连。 */
function systemProxyUrl(result: string): string | undefined {
	const route = result.replace(/;.*/, "").trim();
	if (route === "DIRECT") return undefined;
	const match = /^(PROXY|HTTPS|SOCKS5)\s+(\S+)$/.exec(route);
	if (!match) throw new Error(`Unsupported system proxy route: ${route}`);
	const protocol = match[1] === "PROXY" ? "http" : match[1] === "HTTPS" ? "https" : "socks5";
	return new URL(`${protocol}://${match[2]}`).href;
}
