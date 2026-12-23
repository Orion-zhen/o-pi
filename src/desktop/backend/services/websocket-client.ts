import { CloseEvent, ErrorEvent } from "undici";
import type { OpenWebSocket } from "./client.ts";
import type { SocketCommand, SocketEvent, SocketOptions } from "./contract.ts";

const { CONNECTING, OPEN, CLOSING, CLOSED } = WebSocket;

/** Pi SDK 通过事件接收 Codex 响应，只发送 JSON 文本。 */
export function createDesktopWebSocket(open: OpenWebSocket) {
	return class DesktopWebSocket extends EventTarget {
		readyState: number = CONNECTING;
		private readonly port: Promise<Electron.MessagePortMain | void>;

		constructor(url: string, options: SocketOptions) {
			super();
			this.port = open(url, options).then(port => {
				port.on("message", ({ data }: { data: SocketEvent }) => this.receive(data));
				port.once("close", () => {
					if (this.readyState !== CLOSED) this.disconnected("Desktop WebSocket service closed");
				});
				port.start();
				return port;
			}, (error: Error) => this.disconnected(error.message));
		}
		private post(command: SocketCommand): void {
			void this.port.then(port => port?.postMessage(command));
		}
		send(data: string): void { this.post({ kind: "send", data }); }
		close(code: number, reason: string): void {
			if (this.readyState >= CLOSING) return;
			this.readyState = CLOSING;
			this.post({ kind: "close", code, reason });
		}
		private disconnected(reason: string): void {
			this.receive({ kind: "close", code: 1006, reason, wasClean: false });
		}
		private receive(event: SocketEvent): void {
			switch (event.kind) {
				case "open":
					if (this.readyState !== CONNECTING) return;
					this.readyState = OPEN;
					this.dispatchEvent(new Event("open"));
					return;
				case "message": this.dispatchEvent(new MessageEvent("message", event)); return;
				case "error": this.dispatchEvent(new ErrorEvent("error", event)); return;
				case "close":
					this.readyState = CLOSED;
					this.dispatchEvent(new CloseEvent("close", event));
			}
		}
	};
}
