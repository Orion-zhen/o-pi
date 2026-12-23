import { randomUUID } from "node:crypto";
import path from "node:path";
import { compile, obj, oneOf, union, unknown } from "@earendil-works/pi-schema";
import { connectGuiClient } from "../gui/backend/channel.ts";
import { handleGuiRequest } from "../gui/backend/request.ts";
import { controlSchema, type EngineMessage } from "../gui/shared/protocol/connection.ts";
import { initializeApplication } from "../harness/runtime/initialize.ts";
import type { ClientAction } from "../protocol/actions.ts";
import { requestId } from "../protocol/schema.ts";

process.env.PI_OPI_RESOURCE_DIR = path.join(import.meta.dirname, "resources");
await initializeApplication();
const { AppHost } = await import("../host/app-host.ts");

const isCommand = compile(union([
	controlSchema,
	obj({ kind: oneOf(["subscribe", "unsubscribe"]) }),
	obj({ kind: oneOf(["action", "query"]), id: requestId, value: unknown() }),
])).check;

export function startEngine(cwd: string, post: (json: string) => void) {
	const host = new AppHost();
	const serverId = randomUUID();
	const client = host.createClient(undefined, { fileResources: false });
	const send = (message: EngineMessage) => post(JSON.stringify(message));
	let connection: ReturnType<typeof connectGuiClient> | undefined;

	function observe(action: Extract<ClientAction, { action: "observe" }>) {
		void client.dispatch(action, null).catch(error => client.reportError(error));
	}

	async function execute(kind: "action" | "query", id: number, input: unknown) {
		// 页面重建后请求 ID 可以重用。已提交的操作继续执行，结果只交给原订阅。
		const owner = connection;
		if (!owner) return;
		let reply: EngineMessage;
		try {
			const value = await handleGuiRequest(client, kind, input);
			reply = { kind: "result", id, value };
		} catch (error) {
			reply = { kind: "error", id, message: error instanceof Error ? error.message : String(error) };
		}
		if (owner === connection) send(reply);
	}

	function receive(json: string) {
		const command: unknown = JSON.parse(json);
		if (!isCommand(command)) throw new Error("无效引擎消息。");
		switch (command.kind) {
			case "subscribe":
				connection = connectGuiClient(client, value => send({ kind: "delivery", value }), serverId);
				return observe({ action: "observe", visible: true });
			case "unsubscribe":
				connection?.close();
				connection = undefined;
				return observe({ action: "observe", visible: false });
			case "ack": connection?.acknowledge(command.id); return;
			case "attention": connection?.attend(command.value); return;
			case "observe": {
				const { kind, ...state } = command;
				return observe({ action: kind, ...state });
			}
			case "action": case "query": void execute(command.kind, command.id, command.value); return;
		}
	}

	// 启动可能等待项目信任答复，不能等 start 完成才把收件入口交给宿主。
	void host.start(cwd).catch(error => host.reportStartupError(error));
	return { receive, dispose: () => host.dispose() };
}
