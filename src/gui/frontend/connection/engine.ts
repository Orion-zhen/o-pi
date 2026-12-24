import type { NavigationAction } from "../../../protocol/actions.ts";
import type { ClientEvent } from "../../../protocol/events.ts";
import type { SessionActivity } from "../../../protocol/session-snapshot.ts";
import type { EngineMessage } from "../../shared/protocol/connection.ts";
import type { GuiFrame } from "../../shared/protocol/sync.ts";
import { interruptedRequest } from "./request.ts";

interface EngineBridge extends Pick<MessagePort, "addEventListener" | "removeEventListener"> {
	postMessage(json: string): void;
}

declare global {
	interface Window { opiEngine?: EngineBridge }
}

type Reply = EngineMessage | { kind: "ready" } | { kind: "disconnected"; message: string };
let nextChannel = 0;

type Selection = Extract<ClientEvent, { type: "selected" }>["session"];

export class EngineSession {
	private serverId?: string;
	private selected: Selection = null;
	private activity: SessionActivity[] = [];
	private restore?: { id: string; cwd: string; path: string | null };

	get restoring() { return !!this.restore; }

	receive(frame: GuiFrame): NavigationAction | undefined {
		// 首帧的会话和任务列表可能排在握手之前。先判断是否换了引擎。
		const client = frame.events.find(event => event.type === "client");
		if (client && this.serverId && this.serverId !== client.serverId) {
			if (this.activity.some(item => item.state === "running" || item.state === "waiting")) {
				frame.events.push({ type: "feedback", tone: "warning", message: "未完成的任务已中断。" });
			}
			if (this.selected && !this.restore) {
				const { id, cwd } = this.selected;
				this.restore = { id, cwd, path: this.activity.find(item => item.sessionId === id)?.path ?? null };
			}
		}
		if (client) this.serverId = client.serverId;
		for (const event of frame.events) {
			if (event.type === "activity") this.activity = event.value;
			if (event.type === "startupError") delete this.restore;
			if (event.type === "selected") {
				this.selected = event.session;
				const target = this.restore;
				if (target && event.session?.cwd === target.cwd && (!target.path || event.session.id === target.id)) {
					if (!target.path) event.draftFrom = target.id;
					delete this.restore;
				}
			}
		}
		if (!this.restore || !frame.events.some(event => event.type === "workspaceRoot")) return;
		const { cwd, path } = this.restore;
		return path ? { action: "openSession", path } : { action: "workspace", path: cwd };
	}

	cancelRestore() { delete this.restore; }
}

export function connectEngine(bridge: EngineBridge, receiveFrame: (frame: GuiFrame) => void, ready: () => void, disconnected: (failure?: string) => void) {
	// 同一 WebView 重连时，旧连接发往页面的消息可能仍在队列里。
	let channel: number;
	let attempts = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const requests = new Map<number, { kind: "action" | "query"; resolve(value: unknown): void; reject(error: Error): void }>();
	let nextId = 0;
	let connected = false;
	const send = (value: unknown) => bridge.postMessage(JSON.stringify(value));
	function connect() {
		if (document.visibilityState !== "visible") {
			document.addEventListener("visibilitychange", connect, { once: true });
			return;
		}
		channel = ++nextChannel;
		bridge.addEventListener("message", onMessage);
		bridge.postMessage(`connect:${channel}`);
	}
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
				return ready();
			case "disconnected":
				stop();
				if (attempts === 3) return disconnected(message.message);
				disconnected();
				if (++attempts === 1) connect();
				else timer = setTimeout(connect, (attempts - 1) * 1000);
				return;
			case "delivery":
				if (message.value.id === 1) attempts = 0;
				return receiveFrame(message.value);
			case "result": case "error": {
				const request = requests.get(message.id);
				requests.delete(message.id);
				if (message.kind === "error") request?.reject(new Error(message.message));
				else request?.resolve(message.value);
			}
		}
	}
	connect();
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
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", connect);
			if (channel) bridge.postMessage(`close:${channel}`);
			stop();
		},
	};
}
