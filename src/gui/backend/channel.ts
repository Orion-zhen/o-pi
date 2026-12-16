import { diffList } from "../shared/protocol/list-patch.ts";
import type { HostConnection } from "../../protocol/connection.ts";
import type { HostEvent } from "../../protocol/events.ts";
import type { SessionSnapshot, WorkspaceInfo } from "../../protocol/session-snapshot.ts";
import type { SessionInfo } from "../../harness/session/history/types.ts";
import { diffSnapshot, type GuiDelivery, type GuiFrameEvent, type GuiHandshake, type GuiWireEvent } from "../shared/protocol/sync.ts";

export function connectGuiClient(client: HostConnection, send: (delivery: GuiDelivery) => void, serverId?: string) {
	const channel = new GuiChannel(send);
	const connection = client.connect(event => channel.accept(event), () => channel.close());
	if (serverId !== undefined) channel.accept({ type: "client", id: client.id, serverId });
	return { ...connection, acknowledge: (id: number) => channel.acknowledge(id) };
}

/** 有界发送窗口允许连续推送。窗口满时保留最新状态，不积压 token 事件。 */
export class GuiChannel {
	private current: Extract<HostEvent, { type: "snapshot" | "offlineHistory" }> = { type: "snapshot", value: null };
	private sent: SessionSnapshot | null = null;
	private sessions: SessionInfo[] | undefined;
	private workspaces: WorkspaceInfo[] | undefined;
	private dirty = false;
	// 本批混入替换后，发送时检查正文前缀。
	private appendOnly = true;
	private pending: Exclude<GuiFrameEvent, { type: "snapshot" | "offlineHistory" }>[] = [];
	private sequence = 0;
	private acknowledged = 0;
	private scheduled = false;
	private closed = false;

	constructor(private send: (delivery: GuiDelivery) => void) {}

	accept(event: HostEvent | GuiHandshake): void {
		if (this.closed) return;
		// 提醒不进入绘制流控窗口，后台页面可能暂停确认快照。
		if (event.type === "notification") { this.send({ kind: "notification", value: event.value }); return; }
		if (event.type === "snapshot" || event.type === "offlineHistory") {
			if (this.current.type !== "snapshot" || event.type !== "snapshot" || this.current.value?.streamingMessage !== event.value?.streamingMessage) this.appendOnly = false;
			this.current = event;
			this.dirty = true;
		} else if (event.type === "stream") {
			if (this.current.type !== "snapshot" || this.current.value?.sessionId !== event.sessionId) return;
			this.appendOnly &&= event.appendOnly;
			this.current = { type: "snapshot", value: { ...this.current.value, streamingMessage: event.value } };
			this.dirty = true;
		} else {
			if (event.type === "historyInvalidated") {
				const previous = this.pending.find((item) => item.type === "historyInvalidated");
				if (previous) event = { type: "historyInvalidated", workspaces: previous.workspaces === null || event.workspaces === null
					? null : [...new Set([...previous.workspaces, ...event.workspaces])] };
			}
			if (["selected", "activity", "sessionStats", "telemetry", "sessions", "workspaces", "historyInvalidated", "dialogs", "guiConfig", "notices"].includes(event.type))
				this.pending = this.pending.filter((item) => item.type !== event.type);
			this.pending.push(event);
		}
		this.schedule();
	}

	acknowledge(id: number): void {
		if (id <= this.acknowledged || id > this.sequence) return;
		this.acknowledged = id;
		this.schedule();
	}

	private schedule(): void {
		if (this.closed || this.sequence - this.acknowledged >= 4 || this.scheduled || (!this.dirty && !this.pending.length)) return;
		this.scheduled = true;
		queueMicrotask(() => {
			this.scheduled = false;
			if (this.closed) return;
			const events = this.pending.flatMap((event): GuiWireEvent[] => {
				if (event.type === "sessions") {
					const before = this.sessions;
					this.sessions = event.value;
					if (before) {
						const value = diffList(before, event.value);
						return value ? [{ type: "sessionsPatch", value }] : [];
					}
				}
				if (event.type === "workspaces") {
					const before = this.workspaces;
					this.workspaces = event.value;
					if (before) {
						const value = diffList(before, event.value);
						return value ? [{ type: "workspacesPatch", value }] : [];
					}
				}
				return [event];
			});
			this.pending = [];
			if (this.dirty) {
				const live = this.current.type === "snapshot" ? this.current.value : null;
				events.push(this.sent && live && this.sent.sessionId === live.sessionId ? diffSnapshot(this.sent, live, this.appendOnly) : this.current);
				this.sent = live;
				this.dirty = false;
				this.appendOnly = true;
			}
			if (events.length) this.send({ kind: "frame", id: ++this.sequence, events });
		});
	}

	close(): void {
		this.closed = true;
		this.pending = [];
		this.sent = null;
		this.current = { type: "snapshot", value: null };
		this.sessions = this.workspaces = undefined;
	}
}
