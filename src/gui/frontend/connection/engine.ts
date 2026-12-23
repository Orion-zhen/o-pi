import type { EngineMessage } from "../../shared/protocol/connection.ts";
import type { GuiDelivery } from "../../shared/protocol/sync.ts";
import { interruptedRequest, unconfirmedAction } from "./request.ts";

interface EngineBridge extends Pick<MessagePort, "addEventListener" | "removeEventListener"> {
	postMessage(json: string): void;
}

declare global {
	interface Window { opiEngine?: EngineBridge }
}

type Reply = EngineMessage | { kind: "ready" } | { kind: "disconnected"; message: string };
let nextChannel = 0;

export function connectEngine(bridge: EngineBridge, receive: (delivery: GuiDelivery) => void, ready: () => void, disconnected: (message: string) => void) {
	// 同一 WebView 重连时，旧连接发往页面的消息可能仍在队列里。
	const channel = ++nextChannel;
	const requests = new Map<number, { kind: "action" | "query"; resolve(value: unknown): void; reject(error: Error): void }>();
	let nextId = 0;
	let connected = false;
	const send = (value: unknown) => bridge.postMessage(JSON.stringify(value));
	function stop() {
		connected = false;
		bridge.removeEventListener("message", onMessage);
		for (const request of requests.values()) request.reject(interruptedRequest(request.kind));
		requests.clear();
	}
	function onMessage(event: MessageEvent<string>) {
		const reply = JSON.parse(event.data) as { channel: number; message: Reply };
		if (reply.channel !== channel) return;
		const { message } = reply;
		switch (message.kind) {
			case "ready":
				connected = true;
				send({ kind: "subscribe" });
				return ready();
			case "disconnected": {
				const reason = connected ? `${message.message}。${unconfirmedAction}` : message.message;
				stop();
				return disconnected(reason);
			}
			case "delivery": return receive(message.value);
			case "result": case "error": {
				const request = requests.get(message.id);
				requests.delete(message.id);
				if (message.kind === "error") request?.reject(new Error(message.message));
				else request?.resolve(message.value);
			}
		}
	}
	bridge.addEventListener("message", onMessage);
	bridge.postMessage(`connect:${channel}`);
	return {
		get open() { return connected; },
		control: send,
		post(kind: "action" | "query", value: unknown): Promise<unknown> {
			const id = ++nextId;
			const { promise, resolve, reject } = Promise.withResolvers<unknown>();
			send({ kind, id, value });
			requests.set(id, { kind, resolve, reject });
			return promise;
		},
		close() {
			if (connected) send({ kind: "unsubscribe" });
			stop();
		},
	};
}
