import type { Send } from "@/connection/connection.ts";
import type { ClientEvent } from "../../../../harness/runtime/presentation/protocol/events.ts";
import type { Query } from "../../../../harness/runtime/presentation/protocol/queries.ts";
import type { SessionDialog, SessionNotice, OfflineHistory, SessionSnapshot } from "../../../../harness/runtime/presentation/protocol/state.ts";
import type { SessionViewState } from "./session-views.ts";

export type SessionState = {
	target: NonNullable<Extract<ClientEvent, { type: "selected" }>["session"]>;
	view: SessionViewState;
	dialogs: SessionDialog[];
	notices: SessionNotice[];
	stats: Extract<ClientEvent, { type: "sessionStats" }>["value"] | undefined;
	telemetry: Extract<ClientEvent, { type: "telemetry" }>["value"] | undefined;
} & ({ state: "loading"; snapshot: null } | { state: "offline"; snapshot: OfflineHistory } | { state: "ready"; snapshot: SessionSnapshot });

export type SessionView = SessionState & {
	send: Send;
	query: Query;
};
export type ReadySession = Extract<SessionView, { state: "ready" }>;
