import { net, type MessagePortMain } from "electron";
import type { SocketCommand, SocketEvent, SocketOptions } from "./contract.ts";

export function serveWebSocket(port: MessagePortMain, url: string, options: SocketOptions): () => void {
	const socket = new net.WebSocket(url, options);
	socket.binaryType = "arraybuffer";
	const send = (event: SocketEvent) => port.postMessage(event);
	socket.onopen = () => send({ kind: "open" });
	socket.onmessage = (event: MessageEvent<string | ArrayBuffer>) => send({ kind: "message", data: event.data });
	socket.onerror = () => send({ kind: "error", message: "WebSocket connection failed" });
	socket.onclose = ({ code, reason, wasClean }: CloseEvent) => {
		send({ kind: "close", code, reason, wasClean });
		port.close();
	};
	port.on("message", ({ data }: { data: SocketCommand }) => {
		if (data.kind === "close") socket.close(data.code, data.reason);
		else socket.send(data.data);
	});
	port.start();
	return () => { socket.close(); port.close(); };
}
