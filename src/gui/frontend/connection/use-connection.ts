import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { GuiConnection } from "../../shared/protocol/connection.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";
import { connectGui, type ConnectionStatus } from "./connection.ts";
import { showBrowserNotification } from "./notifications.ts";

export function useConnection(receive: (event: GuiEvent) => void) {
	const onReceive = useEffectEvent(receive);
	const connection = useRef<GuiConnection | undefined>(undefined);
	const [status, setStatus] = useState<ConnectionStatus>("connecting");
	const [revision, setRevision] = useState(0);
	const nextNavigation = useRef(0);
	const [navigation, setNavigation] = useState<number | null>(null);
	const finishNavigation = useCallback((id: number) => setNavigation(current => current === id ? null : current), []);
	useEffect(() => {
		const client = connectGui(status => {
			if (status !== "connected") setNavigation(null);
			setStatus(status);
		});
		connection.current = client;
		const unsubscribe = client.subscribe((event) => {
			if (event.type === "close") { client.close(); setNavigation(null); setStatus("closed"); }
			else if (event.type === "navigationComplete") finishNavigation(event.id);
			else if (event.type === "notification") showBrowserNotification(event.value, () => {
				void client.send({ action: "openSession", id: event.value.sessionId }, null)
					.catch((error: unknown) => onReceive({ type: "feedback", message: String(error), tone: "error" }));
			});
			else if (event.type === "download") download(event);
			else onReceive(event);
		});
		return () => { unsubscribe(); client.close(); connection.current = undefined; };
	}, [revision, finishNavigation]);
	const current = useCallback(() => {
		if (!connection.current) throw new Error("连接尚未就绪。");
		return connection.current;
	}, []);
	const send = useCallback<GuiConnection["send"]>(async (action, sessionId) => {
		if (action.action !== "workspace" && action.action !== "openSession") return current().send(action, sessionId);
		const navigationId = ++nextNavigation.current;
		setNavigation(navigationId);
		// 成功由会话事件流确认，HTTP 响应可能先于目标会话快照到达。
		try { return await current().send({ ...action, navigationId }, sessionId); }
		catch (error) { finishNavigation(navigationId); throw error; }
	}, [current, finishNavigation]);
	const query = useCallback<GuiConnection["query"]>(async (query, sessionId) => current().query(query, sessionId), [current]);
	const reconnect = useCallback(() => setRevision((value) => value + 1), []);
	return { status, navigating: navigation !== null, connected: status === "connected", send, query, reconnect };
}

function download(event: Extract<GuiEvent, { type: "download" }>): void {
	const url = URL.createObjectURL(new Blob([event.content], { type: event.mimeType }));
	const link = document.createElement("a");
	link.href = url; link.download = event.name; link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
