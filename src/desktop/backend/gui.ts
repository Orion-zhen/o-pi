import path from "node:path";
import { exportHtml } from "../../gui/host/session/html.ts";
import { AppHost } from "../../harness/runtime/host/host.ts";
import { readGuiConfig } from "../../harness/runtime/host/config/preferences.ts";
import { handleGuiRequest } from "../../gui/host/request.ts";
import { connectGuiClient } from "../../gui/host/channel.ts";
import type { BackendCommand, BackendMessage, BackendRequest } from "./contract.ts";

const send = (message: BackendMessage) => process.parentPort.postMessage(message);

export function runDesktopBackend(cwd: string): void {
	const gui = new AppHost(exportHtml);
	const client = gui.createClient();
	const config = readGuiConfig();
	const web = config.then(async (document) => {
		if (document.state === "error") throw new Error(document.message);
		const { enabled, host, port } = document.value.desktop_web;
		if (!enabled) return;
		const { startWebServer } = await import("../../gui/host/web-server.ts");
		const server = await startWebServer(gui, { host, port, assets: path.join(import.meta.dirname, "ui") });
		console.log(`opi-desktop web: ${server.url}/`);
		return server;
	}).catch((error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`Desktop Web 启动失败: ${message}`);
		send({ kind: "webError", message });
	});
	async function dispose(): Promise<void> {
		const server = await web;
		try { await server?.close(); }
		finally { await gui.dispose(); }
	}
	client.subscribe((event) => {
		switch (event.type) {
			case "activity":
				send({ kind: "activity", value: event.value.map(({ sessionId, state, completedAt }) => ({ sessionId, state, completedAt })) });
				break;
			case "guiConfig":
				if (event.value.state === "ready") send({ kind: "preventSleep", enabled: event.value.value.prevent_sleep_while_running });
				break;
			case "selected": if (event.session) send({ kind: "selectedDirectory", cwd: event.session.cwd }); break;
			case "workspaces":
				if (process.platform === "darwin") send({ kind: "workspaces", paths: event.value.filter(item => item.exists !== false).map(item => item.path) });
				break;
		}
	});
	if (process.env.OPI_GUI_DEBUG === "1") {
		let latestUser: { sessionId: string; timestamp: number } | undefined;
		client.subscribe((event) => {
			if (event.type === "selected") latestUser = undefined;
			if (event.type !== "snapshot" || !event.value) return;
			const user = event.value.entries.flatMap((entry) => entry.messages).findLast((message) => message.role === "user");
			if (!user || user.timestamp === null) return;
			const sessionId = event.value.sessionId;
			if (latestUser?.sessionId === sessionId && latestUser.timestamp === user.timestamp) return;
			latestUser = { sessionId, timestamp: user.timestamp };
			send({ kind: "userAvailable", sessionId, userTimestamp: user.timestamp, at: Date.now() });
		});
	}
	const resourceReads = new Map<number, AbortController>();
	let connection: ReturnType<typeof connectGuiClient> | undefined;
	process.parentPort.on("message", ({ data }: { data: BackendCommand }) => {
		switch (data.kind) {
			case "attention": connection?.attend(data.value); return;
			case "subscribe":
				connection = connectGuiClient(client, value => send({ kind: "delivery", value, at: Date.now() }));
				void client.dispatch({ action: "observe", visible: true }, null).catch((error: unknown) => gui.reportError(error));
				return;
			case "ack": connection?.acknowledge(data.id); return;
			case "unsubscribe":
				connection?.close();
				connection = undefined;
				void client.dispatch({ action: "observe", visible: false }, null).catch((error: unknown) => gui.reportError(error));
				return;
			case "feedback": client.emit({ type: "feedback", message: data.message, tone: data.tone }); return;
			case "dispose":
				for (const read of resourceReads.values()) read.abort();
				void dispose().then(
					() => process.exit(0),
					(error: unknown) => { console.error(error); process.exit(1); },
				);
				return;
			case "cancelResource": resourceReads.get(data.id)?.abort(); return;
			case "action": case "query": case "resourceBlock": case "resource": case "activeSessions": void execute(data); return;
			default: data satisfies never;
		}
	});
	async function execute(request: BackendRequest): Promise<void> {
		if (request.traced) send({ kind: "requestReceived", id: request.id, at: Date.now() });
		try {
			const value = await call(request);
			send({ kind: "result", id: request.id, value });
		} catch (error) {
			send({ kind: "error", id: request.id, message: error instanceof Error ? error.message : String(error) });
		}
	}
	async function call(request: BackendRequest): Promise<unknown> {
		if (request.kind === "resource" || request.kind === "resourceBlock") {
			const controller = new AbortController();
			resourceReads.set(request.id, controller);
			try {
				return request.kind === "resource" ? await client.openFileResource(request.token, controller.signal)
					: await client.readResourceBlock(request.token, request.position, request.length, controller.signal);
			} finally { resourceReads.delete(request.id); }
		}
		if (request.kind === "activeSessions") return [...gui.sessions.values()].filter((session) => session.activity.state !== "idle").length;
		return handleGuiRequest(client, request.kind, request.value);
	}
	void gui.start(cwd, config).catch((error: unknown) => gui.reportStartupError(error)).then(() => send({ kind: "ready" }));
}
