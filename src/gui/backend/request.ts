import { compile } from "@earendil-works/pi-schema";
import { actionRequest } from "../../protocol/actions.ts";
import { queryRequest } from "../../protocol/queries.ts";
import type { HostConnection } from "../../protocol/connection.ts";

const isAction = compile(actionRequest).check;
const isQuery = compile(queryRequest).check;

export function handleGuiRequest(client: HostConnection, kind: "action" | "query", input: unknown) {
	if (kind === "query") {
		if (!isQuery(input)) throw new Error("无效 GUI 查询参数。");
		return client.query(input);
	}
	if (!isAction(input)) throw new Error("无效 GUI 操作参数。");
	return client.dispatch(input);
}
