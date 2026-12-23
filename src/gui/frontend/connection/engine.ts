import type { EngineMessage, GuiControl } from "../../shared/protocol/connection.ts";
import type { GuiDelivery } from "../../shared/protocol/sync.ts";

interface EngineBridge extends Pick<MessagePort, "addEventListener" | "removeEventListener"> {
	postMessage(json: string): void;
}

declare global {
	interface Window { opiEngine?: EngineBridge }
}

type Reply = EngineMessage | { kind: "ready" } | { kind: "disconnected"; message: string };

export function connectEngine(bridge: EngineBridge, receive: (delivery: GuiDelivery) => void, ready: () => void, disconnected: (message: string) => void) {
	const requests = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
	let nextId = 0;
	let connected = false;
	const send = (value: unknown) => bridge.postMessage(JSON.stringify(value));
	function stop() {
		connected = false;
		bridge.removeEventListener("message", onMessage);
		for (const request of requests.values()) request.reject(new Error("引擎连接中断。请求可能已执行，请检查会话后再决定是否重新提交。"));
		requests.clear();
	}
	function onMessage(event: MessageEvent<string>) {
		const message = JSON.parse(event.data) as Reply;
		switch (message.kind) {
			case "ready":
				connected = true;
				send({ kind: "subscribe" });
				return ready();
			case "disconnected":
				stop();
				return disconnected(message.message);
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
	send({ kind: "connect" });
	return {
		control(value: GuiControl) { if (connected) send(value); },
		async post(kind: "action" | "query", value: unknown): Promise<unknown> {
			if (!connected) throw new Error("引擎尚未连接，请稍后再试。");
			const id = ++nextId;
			const { promise, resolve, reject } = Promise.withResolvers<unknown>();
			send({ kind, id, value });
			requests.set(id, { resolve, reject });
			return promise;
		},
		close() {
			if (connected) send({ kind: "unsubscribe" });
			stop();
		},
	};
}
