import { compile, nul, union, unknown } from "@earendil-works/pi-schema";
import { object, short } from "../shared/protocol/schema.ts";
import { actionSchema, type GuiAction } from "../shared/protocol/actions.ts";
import { querySchema } from "../shared/protocol/queries.ts";
import type { GuiClient } from "./client.ts";

const isRequest = compile(object({ sessionId: union([short, nul()]), value: unknown() })).check;
const isAction = compile(actionSchema).check;
const isQuery = compile(querySchema).check;

export function decodeGuiAction(value: unknown): GuiAction {
	if (!isAction(value)) throw new Error("无效 GUI 操作参数。");
	return value;
}

export function handleGuiRequest(client: GuiClient, kind: "action" | "query", input: unknown) {
	if (!isRequest(input)) throw new Error("无效 GUI 请求，缺少目标会话。");
	const { value, sessionId } = input;
	if (kind === "query") {
		if (!isQuery(value)) throw new Error("无效 GUI 查询参数。");
		return client.query(value, sessionId);
	}
	return client.dispatch(decodeGuiAction(value), sessionId);
}
