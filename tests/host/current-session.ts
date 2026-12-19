import type { AppClient } from "../../src/host/client.ts";
import type { ClientAction } from "../../src/protocol/actions.ts";
import type { ClientQuery } from "../../src/protocol/queries.ts";
import { prompt } from "../helpers/session-fixture.ts";
import { readSnapshot } from "./read-snapshot.ts";

export function dispatchCurrent<A extends ClientAction>(client: AppClient, action: A) {
	return client.dispatch(action, client.selected?.id ?? null);
}

export function currentSession(client: () => AppClient) {
	const dispatch = <A extends ClientAction>(action: A) => dispatchCurrent(client(), action);
	return {
		dispatch,
		query: <Q extends ClientQuery>(query: Q) => queryCurrent(client(), query),
		snapshot: () => readSnapshot(client()),
		send: (text: string) => dispatch(prompt(text)),
		toggle: (name: string, enabled: boolean) => dispatch({ action: "tool", name, enabled }),
		reload: () => dispatch({ action: "reload" }),
	};
}

export function queryCurrent<Q extends ClientQuery>(client: AppClient, query: Q) {
	return client.query(query, client.selected?.id ?? null);
}
