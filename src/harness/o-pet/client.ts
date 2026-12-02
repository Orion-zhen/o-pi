import { randomUUID } from "node:crypto";
import { Socket } from "node:net";
import { checkOPetEndpointDirectory } from "./endpoint.ts";
import { serializeOPetMessage, type OPetEvent } from "./protocol.ts";

const MAX_PENDING_EVENTS = 256;

export class OPetClient {
	private readonly hello: string;
	private readonly pending: string[] = [];
	private socket: Socket | "closed" | undefined;

	constructor(sessionId: string, private readonly endpoint: string) {
		this.hello = serializeOPetMessage({ type: "hello", clientId: randomUUID(), sessionId });
		void this.connect();
	}

	publish(event: OPetEvent): void {
		if (this.socket === "closed") return;
		this.pending.push(serializeOPetMessage({ type: "event", event }));
		if (this.pending.length > MAX_PENDING_EVENTS) this.pending.shift();
		if (this.socket) this.flush(this.socket);
		else void this.connect();
	}

	shutdown(): void {
		const socket = this.socket;
		this.socket = "closed";
		this.pending.length = 0;
		if (!socket || socket === "closed") return;
		if (socket.pending || !socket.writable) socket.destroy();
		else socket.end(serializeOPetMessage({ type: "goodbye" }));
	}

	private async connect(): Promise<void> {
		const socket = new Socket();
		this.socket = socket;
		const disconnect = () => {
			if (this.socket === socket) this.socket = undefined;
			socket.destroy();
		};
		socket.on("error", disconnect);
		socket.once("close", disconnect);
		try {
			await checkOPetEndpointDirectory(this.endpoint);
			if (this.socket !== socket) return;
			socket.once("connect", () => {
				socket.write(this.hello);
				this.flush(socket);
			});
			socket.on("drain", () => this.flush(socket));
			socket.connect(this.endpoint).unref();
		} catch {
			// 桌宠不可用不阻塞会话。下一次发布事件时再连接。
			disconnect();
		}
	}

	private flush(socket: Socket): void {
		if (socket !== this.socket || socket.pending || !socket.writable || socket.writableNeedDrain) return;
		if (!this.pending.length) return;
		socket.write(this.pending.join(""));
		this.pending.length = 0;
	}
}
