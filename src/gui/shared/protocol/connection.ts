import { obj, lit, union, type Static } from "@earendil-works/pi-schema";
import { attentionSchema, requestId } from "../../../protocol/schema.ts";
import type { ClientAction, ClientActionResult } from "../../../protocol/actions.ts";
import type { ClientQuery, ClientQueryResults } from "../../../protocol/queries.ts";

export const controlSchema = union([
	obj({ kind: lit("ack"), id: requestId }),
	obj({ kind: lit("attention"), value: attentionSchema }),
]);
export type GuiControl = Static<typeof controlSchema>;

export interface GuiConnection {
	send<A extends ClientAction>(action: A, sessionId: string | null): Promise<ClientActionResult<A>>;
	query<Q extends ClientQuery>(query: Q, sessionId: string | null): Promise<ClientQueryResults[Q["query"]]>;
	close(): void;
}
