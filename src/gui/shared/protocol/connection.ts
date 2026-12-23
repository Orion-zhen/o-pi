import { obj, lit, union, type Static } from "@earendil-works/pi-schema";
import { observation } from "../../../protocol/actions.ts";
import { attentionSchema, requestId } from "../../../protocol/schema.ts";
import type { HostConnection } from "../../../protocol/connection.ts";
import type { GuiDelivery } from "./sync.ts";

export const controlSchema = union([
	obj({ kind: lit("ack"), id: requestId }),
	obj({ kind: lit("attention"), value: attentionSchema }),
	obj({ kind: lit("observe"), ...observation }),
]);
export type GuiControl = Static<typeof controlSchema>;

export type EngineMessage =
	| { kind: "delivery"; value: GuiDelivery }
	| { kind: "result"; id: number; value?: unknown }
	| { kind: "error"; id: number; message: string };

export interface GuiConnection {
	send: HostConnection["dispatch"];
	query: HostConnection["query"];
	close(): void;
}
