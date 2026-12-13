import { compile, nul, obj, union, unknown } from "@earendil-works/pi-schema";
import { short } from "../../protocol/schema.ts";
import { actionSchema } from "../../protocol/actions.ts";
import { querySchema } from "../../protocol/queries.ts";
import type { HostConnection } from "../../protocol/connection.ts";

const isRequest = compile(obj({ sessionId: union([short, nul()]), value: unknown() })).check;
const isAction = compile(actionSchema).check;
const isQuery = compile(querySchema).check;

export function handleGuiRequest(client: HostConnection, kind: "action" | "query", input: unknown) {
	if (!isRequest(input)) throw new Error("无效 GUI 请求，缺少目标会话。");
	const { value, sessionId } = input;
	if (kind === "query") {
		if (!isQuery(value)) throw new Error("无效 GUI 查询参数。");
		return client.query(value, sessionId);
	}
	if (!isAction(value)) throw new Error("无效 GUI 操作参数。");
	return client.dispatch(value, sessionId);
}
