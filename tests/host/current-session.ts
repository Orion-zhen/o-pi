import type { AppClient } from "../../src/host/client.ts";
import type { BoundAction } from "../../src/protocol/actions.ts";
import { bindRequests } from "../../src/protocol/connection.ts";
import type { BoundQuery } from "../../src/protocol/queries.ts";
import { prompt } from "../helpers/session-fixture.ts";
import { readSnapshot } from "./read-snapshot.ts";

function selectedRequests(client: AppClient) {
	const id = client.selected?.id;
	if (!id) throw new Error("缺少当前会话");
	return bindRequests(client).session(id);
}

export function dispatchCurrent<A extends BoundAction>(client: AppClient, action: A) {
	return selectedRequests(client).dispatch(action);
}

export function queryCurrent<Q extends BoundQuery>(client: AppClient, query: Q) {
	return selectedRequests(client).query(query);
}

export function currentSession(client: () => AppClient) {
	const dispatch = <A extends BoundAction>(action: A) => dispatchCurrent(client(), action);
	return {
		dispatch,
		query: <Q extends BoundQuery>(query: Q) => queryCurrent(client(), query),
		snapshot: () => readSnapshot(client()),
		send: (text: string) => dispatch(prompt(text)),
		toggle: (name: string, enabled: boolean) => dispatch({ action: "tool", name, enabled }),
		reload: () => dispatch({ action: "reload" }),
	};
}
