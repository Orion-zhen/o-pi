import type { SessionInfo } from "../../harness/session/history/types.ts";
import type { AppClient } from "../../host/client.ts";
import type { HostConnection } from "../../protocol/connection.ts";
import type { HostEvent } from "../../protocol/events.ts";
import type { WorkspaceInfo } from "../../protocol/session-snapshot.ts";
import type { GuiControl } from "../shared/protocol/connection.ts";
import { diffList } from "../shared/protocol/list-patch.ts";
import { syncSnapshot, type GuiDelivery, type GuiFrameEvent, type GuiHandshake, type GuiWireEvent, type LiveSnapshot } from "../shared/protocol/sync.ts";

export function connectGuiPage(client: AppClient, send: (delivery: GuiDelivery) => void, serverId: string) {
	const { acknowledge, attend, close } = connectGuiClient(client, send, serverId);
	function control(message: GuiControl) {
		if (message.kind === "ack") return acknowledge(message.id);
		if (message.kind === "attention") return attend(message.value);
		const { kind, ...state } = message;
		void client.dispatch({ sessionId: null, value: { action: kind, ...state } }).catch(error => client.reportError(error));
	}
	return { control, close };
}

export function connectGuiClient(client: HostConnection, send: (delivery: GuiDelivery) => void, serverId?: string) {
	const channel = new GuiChannel(send);
	const connection = client.connect(event => channel.accept(event), () => channel.close());
	if (serverId !== undefined) channel.accept({ type: "client", id: client.id, serverId });
	return { ...connection, acknowledge: (id: number) => channel.acknowledge(id) };
}

/** 有界发送窗口允许连续推送。窗口满时保留最新状态，不积压 token 事件。 */
class GuiChannel {
	private update: LiveSnapshot | { type: "snapshot"; value: null } | Extract<HostEvent, { type: "offlineHistory" }> | undefined;
	private sent: LiveSnapshot | undefined;
	// 本批混入替换后，发送时检查正文前缀。
	private appendOnly = true;
	private sessions: SessionInfo[] | undefined;
	private workspaces: WorkspaceInfo[] | undefined;
	private pending: Exclude<GuiFrameEvent, { type: "snapshot" | "offlineHistory" }>[] = [];
	private sequence = 0;
	private acknowledged = 0;
	private scheduled = false;
	private closed = false;

	constructor(private send: (delivery: GuiDelivery) => void) {}

	private get live() {
		if (!this.update) return this.sent;
		return "base" in this.update ? this.update : undefined;
	}

	accept(event: HostEvent | GuiHandshake): void {
		if (this.closed) return;
		// 提醒不进入绘制流控窗口，后台页面可能暂停确认快照。
		if (event.type === "notification") { this.send({ kind: "notification", value: event.value }); return; }
		if (event.type === "offlineHistory") {
			this.update = event;
		} else if (event.type === "snapshot") {
			const base = event.value;
			this.appendOnly &&= this.live?.streamingMessage === base?.streamingMessage;
			this.update = base ? { base, streamingMessage: base.streamingMessage } : { type: "snapshot", value: null };
		} else if (event.type === "stream") {
			const base = this.live?.base;
			if (base?.sessionId !== event.sessionId) return;
			this.appendOnly &&= event.appendOnly;
			this.update = { base, streamingMessage: event.value };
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
		if (this.closed || this.sequence - this.acknowledged >= 4 || this.scheduled || (!this.update && !this.pending.length)) return;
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
			if (this.update) {
				events.push("base" in this.update ? syncSnapshot(this.sent, this.update, this.appendOnly) : this.update);
				this.sent = this.live;
				this.update = undefined;
				this.appendOnly = true;
			}
			if (events.length) this.send({ kind: "frame", id: ++this.sequence, events });
		});
	}

	close(): void {
		this.closed = true;
		this.pending = [];
		this.sent = this.update = undefined;
		this.sessions = this.workspaces = undefined;
	}
}
