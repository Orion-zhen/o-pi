import type { GuiClient } from "../../../src/gui/host/client.ts";
import type { GuiAction } from "../../../src/gui/shared/protocol/actions.ts";
import type { GuiQuery } from "../../../src/gui/shared/protocol/queries.ts";

export function dispatchCurrent<A extends GuiAction>(client: GuiClient, action: A) {
	return client.dispatch(action, client.selected?.id ?? null);
}

export function queryCurrent<Q extends GuiQuery>(client: GuiClient, query: Q) {
	return client.query(query, client.selected?.id ?? null);
}
