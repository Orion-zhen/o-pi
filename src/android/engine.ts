import { randomUUID } from "node:crypto";
import path from "node:path";
import { compile, obj, oneOf, union, unknown } from "@earendil-works/pi-schema";
import { connectGuiClient } from "../gui/backend/channel.ts";
import { handleGuiRequest } from "../gui/backend/request.ts";
import { fileResourceResponse, isFileMethod } from "../gui/backend/workspace/file-resource.ts";
import { notificationContent } from "../gui/shared/notification.ts";
import { controlSchema, type EngineMessage } from "../gui/shared/protocol/connection.ts";
import { initializeApplication } from "../harness/runtime/initialize.ts";
import type { ClientAction } from "../protocol/actions.ts";
import { requestId } from "../protocol/schema.ts";

process.env.PI_OPI_RESOURCE_DIR = path.join(import.meta.dirname, "resources");
await initializeApplication();
const { AppHost } = await import("../host/app-host.ts");

const isCommand = compile(union([
	controlSchema,
	obj({ kind: oneOf(["action", "query"]), id: requestId, value: unknown() }),
])).check;

type Task = { sessionId: string; title: string; state: "running" | "waiting"; path: string };
type SystemEvent =
	| { kind: "tasks"; tasks: Task[]; awake: boolean }
	| ({ kind: "completed" | "approval"; sessionId: string; path: string } & ReturnType<typeof notificationContent>);

export function startEngine(cwd: string, system: (event: SystemEvent) => void) {
	const host = new AppHost();
	const serverId = randomUUID();
	const client = host.createClient(undefined, { nativeDestination: "android" });

	// 服务订阅不依赖页面，锁屏或 WebView 重建时仍能投递提醒和停止任务。
	let preventSleep = false;
	let tasks: Task[] = [];
	client.subscribe(event => {
		if (event.type === "activity") {
			tasks = event.value.flatMap(({ sessionId, title, state, cwd }) => {
				const session = host.sessions.get(sessionId);
				if (!session || state !== "running" && !(state === "waiting" && session.interactive)) return [];
				return [{ sessionId, path: session.file, title: title || path.basename(cwd), state }];
			});
		} else if (event.type === "guiConfig" && event.value.state === "ready") {
			preventSleep = event.value.value.prevent_sleep_while_running;
		} else if (event.type === "notification") {
			const { sessionId, kind } = event.value;
			const session = host.sessions.get(sessionId);
			if (session) system({ kind, sessionId, path: session.file, ...notificationContent(event.value) });
			return;
		} else return;
		system({ kind: "tasks", tasks, awake: preventSleep && tasks.some(task => task.state === "running") });
	});

	async function file(request: Request) {
		const url = new URL(request.url);
		if (!isFileMethod(request.method) || url.searchParams.get("client") !== client.id) return new Response(null, { status: 403 });
		const token = url.searchParams.get("token") ?? "";
		const resource = await client.openFileResource(token, request.signal);
		return fileResourceResponse(resource, request, (position, length, signal) => client.readResourceBlock(token, position, length, signal));
	}

	function observe(action: Extract<ClientAction, { action: "observe" }>) {
		void client.dispatch(action, null).catch(error => client.reportError(error));
	}

	function connect(post: (json: string) => void) {
		let closed = false;
		const send = (message: EngineMessage) => { if (!closed) post(JSON.stringify(message)); };
		const connection = connectGuiClient(client, value => {
			if (value.kind === "frame") send({ kind: "delivery", value });
		}, serverId);
		observe({ action: "observe", visible: true });

		async function execute(kind: "action" | "query", id: number, input: unknown) {
			let value: unknown;
			try { value = await handleGuiRequest(client, kind, input); }
			catch (error) { return send({ kind: "error", id, message: error instanceof Error ? error.message : String(error) }); }
			send({ kind: "result", id, value });
		}

		function receive(json: string) {
			const command: unknown = JSON.parse(json);
			if (!isCommand(command)) throw new SyntaxError("无效引擎消息。");
			switch (command.kind) {
				case "ack": return connection.acknowledge(command.id);
				case "attention": return connection.attend(command.value);
				case "observe": {
					const { kind, ...state } = command;
					return observe({ action: kind, ...state });
				}
				case "action": case "query": void execute(command.kind, command.id, command.value); return;
			}
		}

		return {
			receive,
			close() {
				closed = true;
				connection.close();
				observe({ action: "observe", visible: false });
			},
		};
	}

	// 启动可能等待项目信任答复，不能等 start 完成才把收件入口交给宿主。
	void host.start(cwd).catch(error => host.reportStartupError(error));
	return {
		connect, file,
		stop(sessionId: string) {
			void client.dispatch({ action: "abort" }, sessionId).catch(error => client.reportError(error));
		},
	};
}
