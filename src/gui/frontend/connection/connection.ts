import type { DesktopBridge } from "../../shared/protocol/desktop.ts";
import type { ActionRequest, BoundAction, GlobalAction, ClientActionResult, VoidAction } from "../../../protocol/actions.ts";
import type { GuiConnection, GuiControl } from "../../shared/protocol/connection.ts";
import type { ClientEvent } from "../../../protocol/events.ts";
import type { QueryRequest, ClientQueryResults } from "../../../protocol/queries.ts";
import { GuiReceiver, WEB_SERVER_RESTARTED, type GuiDelivery, type GuiFrame } from "../../shared/protocol/sync.ts";
import { connectEngine, EngineSession } from "./engine.ts";
import { interruptedRequest } from "./request.ts";
import { diagnosticContext } from "@/diagnostics/diagnostics.ts";
import { notificationDestination, NOTIFICATION_PERMISSION_CHANGED } from "./notifications.ts";

export type Send<A extends VoidAction = Extract<BoundAction, VoidAction>> = (action: A) => Promise<void>;
export type GlobalSend = Send<GlobalAction>;
export type ConfigCommand = Send<Extract<GlobalAction, { action: `save${string}` }>>;
export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "restarted";
export const connectionLabels: Record<ConnectionStatus, string> = {
	connecting: "连接中", connected: "已连接", disconnected: "连接已断开", restarted: "请刷新页面",
};

declare global {
	interface Window { opi?: DesktopBridge }
}

// 标签页内的自动和手动重连都属于同一个服务实例，刷新后重新绑定。
let pageServerId: string | undefined;

export function connectGui(onStatus: (status: ConnectionStatus, failure?: string) => void, onEvent: (event: ClientEvent) => void, session = new EngineSession()): GuiConnection {
	let closed = false;
	let clientId = "";
	let selectedId = sessionStorage.getItem("opi.session");
	let receiver = new GuiReceiver();
	let frame: number | undefined;
	let pending: GuiFrame[] = [];
	const receiveFrame = (delivery: GuiFrame) => {
		if (closed) return;
		pending.push(delivery);
		if (frame !== undefined) return;
		frame = requestAnimationFrame(() => {
			frame = undefined;
			const batch = pending;
			pending = [];
			let snapshot: Extract<ClientEvent, { type: "snapshot" | "offlineHistory" }> | undefined;
			for (const delivery of batch) for (const event of delivery.events) {
				if (closed) return;
				diagnosticContext({ deliveryId: delivery.id, lastEvent: event.type });
				const value = receiver.accept(event);
				if (value.type === "snapshot") diagnosticContext({ sessionId: value.value?.sessionId ?? null, running: value.value?.running ?? null });
				if (value.type === "client") { clientId = value.id; pageServerId = value.serverId; onStatus("connected"); continue; }
				if (value.type === "selected") {
					selectedId = value.session?.id ?? null;
					diagnosticContext({ sessionId: selectedId, running: null });
					if (selectedId) sessionStorage.setItem("opi.session", selectedId);
					else sessionStorage.removeItem("opi.session");
				}
				if (value.type === "snapshot" || value.type === "offlineHistory") snapshot = value;
				else onEvent(value);
			}
			if (snapshot && !closed) onEvent(snapshot);
			const last = batch.at(-1);
			if (!last || closed) return;
			if (desktop) desktop.acknowledge(last.id);
			else control({ kind: "ack", id: last.id });
		});
	};
	const cancelFrame = () => { if (frame !== undefined) cancelAnimationFrame(frame); frame = undefined; pending = []; };
	const desktop = window.opi;
	if (desktop) {
		onStatus("connected");
		const unsubscribe = desktop.subscribe(receiveFrame);
		return {
			send: request => { diagnosticContext({ lastAction: request.value.action }); return desktop.send(request); },
			query: desktop.query,
			close() { closed = true; cancelFrame(); unsubscribe(); },
		};
	}
	const engine = window.opiEngine;
	const reportAttention = () => control({ kind: "attention", value: {
		focused: document.visibilityState === "visible" && document.hasFocus(),
		destination: engine ? null : notificationDestination(),
	} });
	onStatus("connecting");
	const transport = engine ? connectEngine(engine, frame => {
		const target = session.receive(frame);
		receiveFrame(frame);
		if (target) void transport.post("action", { sessionId: null, value: target }).catch((error: Error) => {
			if (!transport.open) return;
			session.cancelRestore();
			onEvent({ type: "feedback", tone: "error", message: error.message });
		});
	}, reportAttention, message => {
		cancelFrame();
		clientId = "";
		receiver = new GuiReceiver();
		if (message) onStatus("disconnected", message);
		else onStatus("connecting");
	}) : connectWeb();
	function control(value: GuiControl) {
		if (transport.open) transport.control(value);
	}
	function post(kind: "action" | "query", request: ActionRequest | QueryRequest) {
		if (!transport.open || !clientId) throw new Error("连接尚未恢复，请稍后再试。");
		return transport.post(kind, request);
	}
	const attentionEvents = ["focus", "blur"];
	if (!engine) attentionEvents.push(NOTIFICATION_PERMISSION_CHANGED);
	for (const event of attentionEvents) window.addEventListener(event, reportAttention);
	document.addEventListener("visibilitychange", reportAttention);
	function send<R extends ActionRequest>(request: R): Promise<ClientActionResult<R["value"]>>;
	async function send(request: ActionRequest): Promise<ClientActionResult> {
		const { value } = request;
		diagnosticContext({ lastAction: value.action });
		if (value.action === "observe") {
			const { action, ...state } = value;
			return control({ kind: action, ...state });
		}
		return await post("action", request) as ClientActionResult;
	}
	return {
		send,
		async query<R extends QueryRequest>(request: R) {
			return await post("query", request) as ClientQueryResults[R["value"]["query"]];
		},
		close() {
			closed = true;
			for (const event of attentionEvents) window.removeEventListener(event, reportAttention);
			document.removeEventListener("visibilitychange", reportAttention);
			cancelFrame(); transport.close();
		},
	};

	function connectWeb() {
		let socket: WebSocket;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let attempts = 0;
		const open = () => {
			if (closed) return;
			if (attempts) onStatus("connecting");
			const url = new URL("/api/events", location.href);
			url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
			if (selectedId) url.searchParams.set("session", selectedId);
			if (pageServerId) url.searchParams.set("server", pageServerId);
			socket = new WebSocket(url);
			socket.onopen = () => { attempts = 0; reportAttention(); };
			socket.onmessage = (message: MessageEvent<string>) => {
				if (closed) return;
				const delivery = JSON.parse(message.data) as GuiDelivery;
				if (delivery.kind === "notification") onEvent({ type: "notification", value: delivery.value });
				else receiveFrame(delivery);
			};
			socket.onclose = (event) => {
				cancelFrame();
				clientId = "";
				if (closed) return;
				if (event.code === WEB_SERVER_RESTARTED) {
					sessionStorage.removeItem("opi.session");
					onStatus("restarted");
					return;
				}
				onStatus("disconnected");
				timer = setTimeout(open, Math.min(1000 * ++attempts, 10_000));
			};
		};
		open();
		return {
			get open() { return socket.readyState === WebSocket.OPEN; },
			control(value: GuiControl) { socket.send(JSON.stringify(value)); },
			async post(kind: "action" | "query", value: unknown): Promise<unknown> {
				let response: Response;
				try {
					response = await fetch(`/api/${kind}`, {
						method: "POST", headers: { "Content-Type": "application/json", "X-Opi-Client": clientId }, body: JSON.stringify(value),
					});
				} catch {
					throw interruptedRequest(kind);
				}
				if (!response.ok) throw new Error(await response.text());
				return response.status === 204 ? undefined : response.json();
			},
			close() { clearTimeout(timer); socket.close(); },
		};
	}
}
