import type { DesktopBridge } from "../../shared/protocol/desktop.ts";
import type { ConfigAction, GlobalAction, GuiAction, GuiActionResult, WorkspaceAction } from "../../shared/protocol/actions.ts";
import type { GuiConnection, GuiControl } from "../../shared/protocol/connection.ts";
import { WEB_SERVER_RESTARTED, type GuiEvent } from "../../shared/protocol/events.ts";
import type { GuiQuery, GuiQueryResults } from "../../shared/protocol/queries.ts";
import { GuiReceiver, type GuiDelivery, type GuiFrame } from "../../shared/protocol/sync.ts";
import { diagnosticContext } from "@/diagnostics/diagnostics.ts";
import { notificationDestination, NOTIFICATION_PERMISSION_CHANGED } from "./notifications.ts";

export type Send<A extends GuiAction = Exclude<GuiAction, { action: "consumeCodexCredit" }>> = (action: A) => Promise<void>;
export type GlobalSend = Send<GlobalAction | WorkspaceAction>;
export type ConfigCommand = (action: ConfigAction) => Promise<void>;
export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "closed" | "restarted";
export const connectionLabels: Record<ConnectionStatus, string> = {
	connecting: "连接中", connected: "已连接", disconnected: "已断开，后台任务不会因此停止", closed: "会话已关闭", restarted: "请刷新页面",
};

declare global {
	interface Window { opi?: DesktopBridge }
}

// 标签页内的自动和手动重连都属于同一个服务实例，刷新后重新绑定。
let pageServerId: string | undefined;

export function connectGui(onStatus: (status: ConnectionStatus) => void): GuiConnection {
	const listeners = new Set<(event: GuiEvent) => void>();
	let clientId = "";
	let selectedId = sessionStorage.getItem("opi.session");
	const receiver = new GuiReceiver();
	let frame: number | undefined;
	let pending: { delivery: GuiFrame; acknowledge: (id: number) => void }[] = [];
	const receive = (delivery: GuiDelivery, acknowledge: (id: number) => void) => {
		if (delivery.kind === "notification") {
			for (const listener of listeners) listener({ type: "notification", value: delivery.value });
			return;
		}
		pending.push({ delivery, acknowledge });
		if (frame !== undefined) return;
		frame = requestAnimationFrame(() => {
			frame = undefined;
			const batch = pending;
			pending = [];
			let snapshot: Extract<GuiEvent, { type: "snapshot" | "offlineHistory" }> | undefined;
			for (const { delivery } of batch) for (const event of delivery.events) {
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
				else for (const listener of listeners) listener(value);
			}
			if (snapshot) for (const listener of listeners) listener(snapshot);
			const last = batch.at(-1);
			if (last) last.acknowledge(last.delivery.id);
		});
	};
	const cancelFrame = () => { if (frame !== undefined) cancelAnimationFrame(frame); frame = undefined; pending = []; };
	const subscribe: GuiConnection["subscribe"] = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
	const desktop = window.opi;
	if (desktop) {
		onStatus("connected");
		const unsubscribe = desktop.subscribe((delivery) => receive(delivery, desktop.acknowledge));
		return {
			send: (action, sessionId) => { diagnosticContext({ lastAction: action.action }); return desktop.send(action, sessionId); },
			query: desktop.query, subscribe,
			close() { cancelFrame(); unsubscribe(); desktop.close(); listeners.clear(); },
		};
	}
	let closed = false;
	let socket: WebSocket;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let attempts = 0;
	const control = (value: GuiControl) => {
		if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
	};
	const reportAttention = () => control({ kind: "attention", value: {
		focused: document.visibilityState === "visible" && document.hasFocus(),
		destination: notificationDestination(),
	} });
	const attentionEvents = ["focus", "blur", NOTIFICATION_PERMISSION_CHANGED] as const;
	for (const event of attentionEvents) window.addEventListener(event, reportAttention);
	document.addEventListener("visibilitychange", reportAttention);
	const open = () => {
		if (closed) return;
		onStatus("connecting");
		const url = new URL("/api/events", location.href);
		url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
		if (selectedId) url.searchParams.set("session", selectedId);
		if (pageServerId) url.searchParams.set("server", pageServerId);
		const client = new WebSocket(url);
		socket = client;
		client.onopen = () => { attempts = 0; reportAttention(); };
		client.onmessage = (message: MessageEvent<string>) => receive(JSON.parse(message.data) as GuiDelivery, (id) => {
			if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ kind: "ack", id } satisfies GuiControl));
		});
		client.onclose = (event) => {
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
	const post = async (kind: "action" | "query", value: unknown): Promise<Response> => {
		if (socket.readyState !== WebSocket.OPEN || !clientId) throw new Error("连接尚未恢复，请稍后再试。");
		let response: Response;
		try {
			response = await fetch(`/api/${kind}`, {
				method: "POST", headers: { "Content-Type": "application/json", "X-Opi-Client": clientId }, body: JSON.stringify(value),
			});
		} catch {
			throw new Error(kind === "query" ? "查询连接中断，请恢复连接后重试。"
				: "连接中断。请求可能已执行，请恢复连接并检查会话后再决定是否重新提交。");
		}
		if (!response.ok) throw new Error(await response.text());
		return response;
	};
	open();
	return {
		async send<A extends GuiAction>(value: A, sessionId: string | null): Promise<GuiActionResult<A>> {
			diagnosticContext({ lastAction: value.action });
			const response = await post("action", { value, sessionId });
			const result: unknown = value.action === "consumeCodexCredit" ? await response.json() : undefined;
			return result as GuiActionResult<A>;
		},
		async query<Q extends GuiQuery>(query: Q, sessionId: string | null): Promise<GuiQueryResults[Q["query"]]> {
			const value: unknown = await (await post("query", { value: query, sessionId })).json();
			return value as GuiQueryResults[Q["query"]];
		},
		subscribe,
		close() {
			closed = true;
			for (const event of attentionEvents) window.removeEventListener(event, reportAttention);
			document.removeEventListener("visibilitychange", reportAttention);
			clearTimeout(timer); cancelFrame(); socket.close(); listeners.clear();
		},
	};
}
