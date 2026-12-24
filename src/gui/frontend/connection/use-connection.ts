import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { GuiConnection } from "../../shared/protocol/connection.ts";
import { bindRequests } from "../../../protocol/connection.ts";
import type { ClientEvent } from "../../../protocol/events.ts";
import { EngineSession } from "./engine.ts";
import { connectGui, type ConnectionStatus } from "./connection.ts";
import { showBrowserNotification } from "./notifications.ts";

export function useConnection(receive: (event: ClientEvent) => void) {
	const onReceive = useEffectEvent(receive);
	const connection = useRef<GuiConnection | undefined>(undefined);
	const [status, setStatus] = useState<ConnectionStatus>("connecting");
	const [failure, setFailure] = useState<string>();
	const [engineSession] = useState(() => new EngineSession());
	const [revision, setRevision] = useState(0);
	const nextNavigation = useRef(0);
	const [navigation, setNavigation] = useState<number | null>(null);
	const finishNavigation = useCallback((id: number) => setNavigation(current => current === id ? null : current), []);
	useEffect(() => {
		const client = connectGui((status, reason) => {
			if (status !== "connected") setNavigation(null);
			if (status !== "connecting") setFailure(reason);
			setStatus(status);
		}, (event) => {
			if (event.type === "navigationComplete") finishNavigation(event.id);
			else if (event.type === "notification") showBrowserNotification(event.value, () => {
				void client.send({ sessionId: null, value: { action: "openSession", id: event.value.sessionId } })
					.catch((error: unknown) => onReceive({ type: "feedback", message: String(error), tone: "error" }));
			});
			else onReceive(event);
		}, engineSession);
		connection.current = client;
		return () => { client.close(); connection.current = undefined; };
	}, [revision, finishNavigation, engineSession]);
	const current = useCallback(() => {
		if (!connection.current) throw new Error("连接尚未就绪。");
		return connection.current;
	}, []);
	const dispatch = useCallback<GuiConnection["send"]>(async request => {
		const action = request.value;
		if (action.action !== "workspace" && action.action !== "openSession") return current().send(request);
		const navigationId = ++nextNavigation.current;
		setNavigation(navigationId);
		// 成功由会话事件流确认，HTTP 响应可能先于目标会话快照到达。
		try { return await current().send({ ...request, value: { ...action, navigationId } }); }
		catch (error) { finishNavigation(navigationId); throw error; }
	}, [current, finishNavigation]);
	const requests = useMemo(() => bindRequests({ dispatch, query: async request => current().query(request) }), [current, dispatch]);
	const reconnect = useCallback(() => setRevision((value) => value + 1), []);
	return { status, failure, navigating: navigation !== null, connected: status === "connected" && !engineSession.restoring, ...requests, reconnect };
}
