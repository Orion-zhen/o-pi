import { compile, nul, union, unknown } from "@earendil-works/pi-schema";
import { object, short } from "../../harness/runtime/presentation/protocol/schema.ts";
import { actionSchema } from "../../harness/runtime/presentation/protocol/actions.ts";
import { querySchema } from "../../harness/runtime/presentation/protocol/queries.ts";
import type { AppClient } from "../../harness/runtime/host/client.ts";

const isRequest = compile(object({ sessionId: union([short, nul()]), value: unknown() })).check;
const isAction = compile(actionSchema).check;
const isQuery = compile(querySchema).check;

export function handleGuiRequest(client: AppClient, kind: "action" | "query", input: unknown) {
	if (!isRequest(input)) throw new Error("无效 GUI 请求，缺少目标会话。");
	const { value, sessionId } = input;
	if (kind === "query") {
		if (!isQuery(value)) throw new Error("无效 GUI 查询参数。");
		return client.query(value, sessionId);
	}
	if (!isAction(value)) throw new Error("无效 GUI 操作参数。");
	return client.dispatch(value, sessionId);
}
