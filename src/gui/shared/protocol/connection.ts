import { int, lit, union, type Static } from "@earendil-works/pi-schema";
import { attentionSchema, object } from "../../../harness/runtime/presentation/protocol/schema.ts";
import type { ClientAction, ClientActionResult } from "../../../harness/runtime/presentation/protocol/actions.ts";
import type { ClientQuery, ClientQueryResults } from "../../../harness/runtime/presentation/protocol/queries.ts";

export const controlSchema = union([
	object({ kind: lit("ack"), id: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) }),
	object({ kind: lit("attention"), value: attentionSchema }),
]);
export type GuiControl = Static<typeof controlSchema>;

export interface GuiConnection {
	send<A extends ClientAction>(action: A, sessionId: string | null): Promise<ClientActionResult<A>>;
	query<Q extends ClientQuery>(query: Q, sessionId: string | null): Promise<ClientQueryResults[Q["query"]]>;
	close(): void;
}
