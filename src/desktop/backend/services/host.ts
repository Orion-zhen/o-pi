import { finished } from "node:stream/promises";
import { session, MessageChannelMain, utilityProcess, type ForkOptions, type MessagePortMain, type UtilityProcess } from "electron";
import type { AgentSignal } from "../../../harness/platform/process/host-services.ts";
import type { ProcessEvent, ServiceCall, ServiceReply, ServiceRequest } from "./contract.ts";
import { serveWebSocket } from "./websocket-host.ts";

/** 主进程创建所有工作进程，并为每个进程绑定独立的服务通道。 */
export function forkDesktopWorker(entry: string, args: string[], options: ForkOptions): UtilityProcess {
	const child = utilityProcess.fork(entry, args, { ...options, session: session.defaultSession });
	const { port1, port2 } = new MessageChannelMain();
	const resources = new Set<() => void>();
	const reply = (value: ServiceReply) => port1.postMessage(value);
	port1.on("message", ({ data }) => {
		const { id, request } = data as ServiceCall;
		if (request.kind === "proxy") {
			void session.defaultSession.resolveProxy(request.url).then(
				(value) => reply({ id, kind: "proxy", value }),
				(error: unknown) => reply({ id, kind: "error", message: String(error) }),
			);
			return;
		}
		const { port1: port, port2: channel } = new MessageChannelMain();
		try {
			const dispose = request.kind === "websocket"
				? serveWebSocket(port, request.url, request.options)
				: serveProcess(entry, port, request);
			resources.add(dispose);
			port.once("close", () => { resources.delete(dispose); dispose(); });
			port1.postMessage({ id, kind: "port" } satisfies ServiceReply, [channel]);
		} catch (error) {
			port.close();
			channel.close();
			reply({ id, kind: "error", message: String(error) });
		}
	});
	port1.start();
	child.postMessage(null, [port2]);
	child.once("exit", () => {
		port1.close();
		for (const dispose of resources) dispose();
		resources.clear();
	});
	return child;
}

function serveProcess(entry: string, port: MessagePortMain, request: Extract<ServiceRequest, { kind: "spawn" }>): () => void {
	const env = Object.fromEntries(Object.entries(request.env).filter(([, value]) => value !== undefined));
	const child = forkDesktopWorker(entry, [], {
		cwd: request.cwd, env, stdio: "pipe", serviceName: "opi-desktop subagent",
	});
	const { stdout, stderr } = child as Record<"stdout" | "stderr", NodeJS.ReadableStream>;
	stdout.on("data", (data: Buffer) => port.postMessage({ kind: "stdout", data } satisfies ProcessEvent));
	stderr.on("data", (data: Buffer) => port.postMessage({ kind: "stderr", data } satisfies ProcessEvent));
	let exited = false;
	const kill = (signal: AgentSignal) => {
		if (exited) return;
		if (signal === "SIGTERM") child.kill();
		else if (child.pid !== undefined) process.kill(child.pid, signal);
	};
	// exit 可能先于管道尾部数据到达，最后一轮结果必须在退出码之前转发。
	const drained = Promise.allSettled([finished(stdout), finished(stderr)]);
	child.once("exit", async (code) => {
		exited = true;
		await drained;
		port.postMessage({ kind: "exit", code } satisfies ProcessEvent);
		port.close();
	});
	port.on("message", ({ data }: { data: AgentSignal }) => kill(data));
	port.start();
	// 通道丢失后无人等待退出，直接清理孤立子进程。
	return () => kill("SIGKILL");
}
