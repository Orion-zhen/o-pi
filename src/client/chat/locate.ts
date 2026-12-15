import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { HistoryEntry, ChatMessage } from "../../protocol/messages.ts";

type ContextHistory = Pick<SessionSnapshot, "entries" | "contextEntryIds">;

function indexHistory(snapshot: ContextHistory) {
	const byId = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
	// 上下文 ID 与条目由同一次宿主投影生成，增量合并后一起交给界面。
	const context = snapshot.contextEntryIds.map((id) => byId.get(id) as HistoryEntry);
	return { byId, context };
}

export function contextMessages(snapshot: ContextHistory): ChatMessage[] {
	return indexHistory(snapshot).context.flatMap((entry) => entry.messages);
}

/** 旧分支和已压缩消息只读预览，不改变 SDK 的活动分支。 */
export function locateTranscript(snapshot: ContextHistory, target: string | undefined) {
	const { byId, context } = indexHistory(snapshot);
	const entry = target ? byId.get(target) : undefined;
	const preview = !!entry && !(entry.messages.length && snapshot.contextEntryIds.includes(entry.id));
	const located = preview ? locateBranch(byId, entry.id) : projectMessages(context);
	return { ...located, entriesById: byId, preview,
		contextCount: preview ? context.reduce((count, entry) => count + entry.messages.length, 0) : located.messages.length,
	};
}

export function locateBranch(byId: ReadonlyMap<string, HistoryEntry>, leafId: string | null) {
	const branch: HistoryEntry[] = [];
	let entry = leafId ? byId.get(leafId) : undefined;
	while (entry) { branch.push(entry); entry = entry.parentId ? byId.get(entry.parentId) : undefined; }
	return projectMessages(branch.reverse());
}

function projectMessages(entries: HistoryEntry[]) {
	const messages: ChatMessage[] = [];
	const entryIds: string[] = [];
	const omitted = new Set<string>();
	for (const { contextEdit } of entries) {
		if (!contextEdit) continue;
		if (contextEdit.omitted) omitted.add(contextEdit.targetId);
		else omitted.delete(contextEdit.targetId);
	}
	for (const entry of entries) for (const message of entry.messages) {
		messages.push(message.role === "toolResult" && omitted.has(entry.id) ? { ...message, pruned: true } : message);
		entryIds.push(entry.id);
	}
	return { messages, entryIds };
}
