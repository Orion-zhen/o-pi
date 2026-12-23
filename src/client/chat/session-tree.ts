import type { HistoryEntry, ChatMessage } from "../../protocol/messages.ts";
import { isHiddenCustom } from "./items.ts";

export type EntryMessage = Exclude<ChatMessage, { role: "system" | "toolResult" }>;

export interface SessionTreeNode {
	entry: HistoryEntry;
	message: EntryMessage;
	children: SessionTreeNode[];
}

export function messageText(message: EntryMessage, mode: "copy" | "preview"): string {
	const value = message.role === "bashExecution" ? message.command
		: message.role === "compactionSummary" || message.role === "branchSummary" ? message.summary : message.content;
	if (typeof value === "string") return value;
	return value.flatMap(block => {
		if (block.type === "text") return [block.text];
		return mode === "preview" && block.type === "image" ? ["[图片]"] : [];
	}).join(mode === "preview" ? " " : "\n\n");
}

export function entryMessage(entry: HistoryEntry): EntryMessage | undefined {
	const message = entry.messages.find((message) => message.role !== "system");
	if (!message || message.role === "toolResult" || isHiddenCustom(message)) return undefined;
	return message;
}

export function hasEntryActions(message: EntryMessage): boolean {
	return message.role !== "assistant"
		|| (message.stopReason !== "stop" && message.stopReason !== "toolUse")
		|| message.content.some((block) => block.type === "text" && block.text.trim().length > 0);
}

export function sessionTree(entries: HistoryEntry[], leafId: string | null): SessionTreeNode[] {
	return buildSessionTree<SessionTreeNode>(entries, leafId, (entry, message) => ({ entry, message, children: [] }));
}

export function buildSessionTree<T extends { children: T[] }>(entries: HistoryEntry[], leafId: string | null,
	createNode: (entry: HistoryEntry, message: EntryMessage) => T | undefined): T[] {
	const ids = new Set(entries.map(entry => entry.id));
	const children = Map.groupBy(entries, ({ id, parentId }) => parentId && parentId !== id && ids.has(parentId) ? parentId : null);
	const result: T[] = [];
	const pending = (children.get(null) ?? []).reverse().map(entry => ({ entry, target: result }));
	// 用显式栈跳过长会话中的隐藏条目，其子节点仍挂到最近的可见祖先下。
	for (let next = pending.pop(); next; next = pending.pop()) {
		const { entry } = next;
		const message = entryMessage(entry);
		const node = message && (entry.id === leafId || hasEntryActions(message)) ? createNode(entry, message) : undefined;
		if (node) next.target.push(node);
		const branch = children.get(entry.id);
		if (!branch) continue;
		const target = node?.children ?? next.target;
		if (branch.length > 1) branch.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).reverse();
		for (const child of branch) pending.push({ entry: child, target });
	}
	return result;
}
