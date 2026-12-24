import { obj, lit, union, type Static } from "@earendil-works/pi-schema";
import { visibleObservation } from "../../../protocol/actions.ts";
import { attentionSchema, requestId } from "../../../protocol/schema.ts";
import type { HostConnection } from "../../../protocol/connection.ts";
import type { GuiFrame } from "./sync.ts";

export const controlSchema = union([
	obj({ kind: lit("ack"), id: requestId }),
	obj({ kind: lit("attention"), value: attentionSchema }),
	obj({ kind: lit("observe"), visible: lit(false) }),
	obj({ kind: lit("observe"), ...visibleObservation }),
]);
export type GuiControl = Static<typeof controlSchema>;

export type EngineMessage =
	| { kind: "delivery"; value: GuiFrame }
	| { kind: "result"; id: number; value?: unknown }
	| { kind: "error"; id: number; message: string };

export interface GuiConnection {
	send: HostConnection["dispatch"];
	query: HostConnection["query"];
	close(): void;
}
