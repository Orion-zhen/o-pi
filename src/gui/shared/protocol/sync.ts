import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Attention } from "../../../harness/integrations/attention.ts";
import { applyList, type ListPatch } from "./list-patch.ts";
import type { ClientEvent } from "../../../protocol/events.ts";
import type { SessionSnapshot, WorkspaceInfo } from "../../../protocol/session-snapshot.ts";
import type { SessionInfo } from "../../../harness/session/history/types.ts";

type Block = AssistantMessage["content"][number];
type BlockPatch = { index: number; value: Block } | { index: number; field: "text" | "thinking"; delta: string };
type StreamingPatch = { kind: "replace"; value: SessionSnapshot["streamingMessage"] } | {
	kind: "content";
	blocks: BlockPatch[];
	length: number;
	metadata?: Omit<AssistantMessage, "content">;
};
interface Tail<T> { keep: number; items: T[] }
interface GuiPatch {
	type: "patch";
	sessionId: string;
	value: Partial<Omit<SessionSnapshot, "entries" | "streamingMessage">>;
	entries?: Tail<SessionSnapshot["entries"][number]> | undefined;
	streamingMessage?: StreamingPatch | undefined;
}
export const WEB_SERVER_RESTARTED = 4001;
export type GuiHandshake = { type: "client"; id: string; serverId: string };
export type GuiFrameEvent = Exclude<ClientEvent, { type: "notification" }> | GuiHandshake;
export type GuiWireEvent = GuiFrameEvent | GuiPatch
	| { type: "sessionsPatch"; value: ListPatch<SessionInfo> }
	| { type: "workspacesPatch"; value: ListPatch<WorkspaceInfo> };
export interface GuiFrame { kind: "frame"; id: number; events: GuiWireEvent[] }
export type GuiDelivery = GuiFrame | { kind: "notification"; value: Attention };

function tail<T>(before: T[], after: T[]): Tail<T> | undefined {
	if (before === after) return undefined;
	let keep = 0;
	while (keep < before.length && before[keep] === after[keep]) keep++;
	return keep === before.length && keep === after.length ? undefined : { keep, items: after.slice(keep) };
}

function streamPatch(before: SessionSnapshot["streamingMessage"], after: SessionSnapshot["streamingMessage"], appendOnly: boolean): StreamingPatch | undefined {
	if (before === after) return undefined;
	if (before?.role !== "assistant" || after?.role !== "assistant" || before.timestamp !== after.timestamp)
		return { kind: "replace", value: after };
	const blocks: BlockPatch[] = [];
	for (const [index, block] of after.content.entries()) {
		const old = before.content[index];
		if (old === block) continue;
		if (old?.type === "text" && block.type === "text" && old.textSignature === block.textSignature && (appendOnly || block.text.startsWith(old.text))) {
			if (block.text !== old.text) blocks.push({ index, field: "text", delta: block.text.slice(old.text.length) });
		} else if (old?.type === "thinking" && block.type === "thinking" && old.thinkingSignature === block.thinkingSignature
			&& old.redacted === block.redacted && (appendOnly || block.thinking.startsWith(old.thinking))) {
			if (block.thinking !== old.thinking) blocks.push({ index, field: "thinking", delta: block.thinking.slice(old.thinking.length) });
		} else if (JSON.stringify(old) !== JSON.stringify(block)) blocks.push({ index, value: block });
	}
	const { content: _before, ...oldMetadata } = before;
	const { content: _after, ...metadata } = after;
	const changed = JSON.stringify(oldMetadata) !== JSON.stringify(metadata);
	if (!blocks.length && !changed && before.content.length === after.content.length) return undefined;
	return { kind: "content", blocks, length: after.content.length, ...(changed ? { metadata } : {}) };
}

export type LiveSnapshot = { base: SessionSnapshot; streamingMessage: SessionSnapshot["streamingMessage"] };

/** 纯流式帧沿用原始快照，只比较正文。首帧或切换会话才合成完整快照。 */
export function syncSnapshot(sent: LiveSnapshot | undefined, current: LiveSnapshot, appendOnly: boolean): GuiWireEvent {
	const { base, streamingMessage } = current;
	if (sent?.base.sessionId !== base.sessionId) {
		return { type: "snapshot", value: base.streamingMessage === streamingMessage ? base : { ...base, streamingMessage } };
	}
	const patch: GuiPatch = {
		type: "patch", sessionId: base.sessionId, value: {},
		streamingMessage: streamPatch(sent.streamingMessage, streamingMessage, appendOnly),
	};
	if (sent.base === base) return patch;
	patch.entries = tail(sent.base.entries, base.entries);
	for (const key of Object.keys(base) as (keyof SessionSnapshot)[]) {
		if (key === "entries" || key === "streamingMessage") continue;
		if (base[key] !== sent.base[key] && JSON.stringify(base[key]) !== JSON.stringify(sent.base[key]))
			Object.assign(patch.value, { [key]: base[key] });
	}
	return patch;
}

function applyPatch(snapshot: SessionSnapshot, patch: GuiPatch): SessionSnapshot {
	let streamingMessage = snapshot.streamingMessage;
	const change = patch.streamingMessage;
	if (change?.kind === "replace") streamingMessage = change.value;
	else if (change?.kind === "content") {
		if (streamingMessage?.role !== "assistant") throw new Error("流式内容增量缺少模型消息基线。");
		const content = streamingMessage.content.slice(0, change.length);
		for (const block of change.blocks) {
			if ("value" in block) content[block.index] = block.value;
			else {
				const old = content[block.index];
				if (old?.type !== block.field) throw new Error(`流式增量与基线不符：块 ${block.index} 应为 ${block.field}。`);
				content[block.index] = old.type === "text" ? { ...old, text: old.text + block.delta } : { ...old, thinking: old.thinking + block.delta };
			}
		}
		streamingMessage = { ...streamingMessage, ...change.metadata, content };
	}
	return {
		...snapshot, ...patch.value, streamingMessage,
		entries: patch.entries ? [...snapshot.entries.slice(0, patch.entries.keep), ...patch.entries.items] : snapshot.entries,
	};
}

export class GuiReceiver {
	private snapshot: SessionSnapshot | null = null;
	private sessions: SessionInfo[] | undefined;
	private workspaces: WorkspaceInfo[] | undefined;
	accept(event: GuiWireEvent): GuiFrameEvent {
		if (event.type === "sessions") this.sessions = event.value;
		if (event.type === "workspaces") this.workspaces = event.value;
		if (event.type === "sessionsPatch") {
			if (!this.sessions) throw new Error("会话目录增量缺少初始状态。");
			this.sessions = applyList(this.sessions, event.value);
			return { type: "sessions", value: this.sessions };
		}
		if (event.type === "workspacesPatch") {
			if (!this.workspaces) throw new Error("工作区目录增量缺少初始状态。");
			this.workspaces = applyList(this.workspaces, event.value);
			return { type: "workspaces", value: this.workspaces };
		}
		if (event.type === "snapshot") this.snapshot = event.value;
		if (event.type === "offlineHistory") this.snapshot = null;
		if (event.type !== "patch") return event;
		if (!this.snapshot || this.snapshot.sessionId !== event.sessionId) throw new Error("会话增量缺少初始状态。");
		this.snapshot = applyPatch(this.snapshot, event);
		return { type: "snapshot", value: this.snapshot };
	}
}
