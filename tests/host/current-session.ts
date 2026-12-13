import type { AppClient } from "../../src/host/client.ts";
import type { ClientAction } from "../../src/protocol/actions.ts";
import type { ClientQuery } from "../../src/protocol/queries.ts";

export function dispatchCurrent<A extends ClientAction>(client: AppClient, action: A) {
	return client.dispatch(action, client.selected?.id ?? null);
}

export function queryCurrent<Q extends ClientQuery>(client: AppClient, query: Q) {
	return client.query(query, client.selected?.id ?? null);
}
