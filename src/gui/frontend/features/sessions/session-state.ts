import type { Send } from "@/connection/connection.ts";
import type { ClientEvent } from "../../../../protocol/events.ts";
import type { Query } from "../../../../protocol/queries.ts";
import type { SessionDialog, SessionNotice } from "../../../../protocol/dialogs.ts";
import type { OfflineHistory, SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import type { SessionViewState } from "./session-views.ts";

type LiveContent = Pick<SessionSnapshot, "streamingMessage" | "liveTools">;
export type SessionFrame = Omit<SessionSnapshot, keyof LiveContent>;

// 只有时间线订阅逐帧追加的内容。其他字段变化时更换整个快照和订阅源。
export class SessionStream {
	private listeners = new Set<() => void>();
	constructor(private content: LiveContent) {}
	read = () => this.content;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};
	update(content: LiveContent) {
		if (this.content.streamingMessage === content.streamingMessage && this.content.liveTools === content.liveTools) return;
		this.content = content;
		for (const listener of this.listeners) listener();
	}
}

export type SessionState = {
	target: NonNullable<Extract<ClientEvent, { type: "selected" }>["session"]>;
	view: SessionViewState;
	dialogs: SessionDialog[];
	notices: SessionNotice[];
	stats: Extract<ClientEvent, { type: "sessionStats" }>["value"] | undefined;
	telemetry: Extract<ClientEvent, { type: "telemetry" }>["value"] | undefined;
} & (
	| { state: "loading"; snapshot: null; stream: null }
	| { state: "offline"; snapshot: OfflineHistory; stream: null }
	| { state: "ready"; snapshot: SessionFrame; stream: SessionStream }
);

export type SessionView = SessionState & {
	send: Send;
	query: Query;
};
export type ReadySession = Extract<SessionView, { state: "ready" }>;
