import type { AppClient } from "../../../../src/harness/runtime/host/client.ts";
import type { ClientAction } from "../../../../src/harness/runtime/presentation/protocol/actions.ts";
import type { ClientQuery } from "../../../../src/harness/runtime/presentation/protocol/queries.ts";

export function dispatchCurrent<A extends ClientAction>(client: AppClient, action: A) {
	return client.dispatch(action, client.selected?.id ?? null);
}

export function queryCurrent<Q extends ClientQuery>(client: AppClient, query: Q) {
	return client.query(query, client.selected?.id ?? null);
}
