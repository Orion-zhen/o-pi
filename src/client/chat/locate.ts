import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { HistoryEntry, ChatMessage } from "../../protocol/messages.ts";

type ContextHistory = Pick<SessionSnapshot, "entries" | "contextEntryIds">;
type History = ContextHistory & Pick<SessionSnapshot, "leafId">;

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
export function locateTranscript(snapshot: History, target: string | undefined) {
	const { byId, context } = indexHistory(snapshot);
	const entry = target ? byId.get(target) : undefined;
	const preview = Boolean(entry && !(entry.messages.length && snapshot.contextEntryIds.includes(entry.id)));
	const located = locateBranch(byId, preview && target ? target : snapshot.leafId, preview ? undefined : context);
	return { ...located, entriesById: byId, preview,
		contextCount: preview ? context.reduce((count, entry) => count + entry.messages.length, 0) : located.messages.length,
	};
}

export function locateBranch(byId: ReadonlyMap<string, HistoryEntry>, leafId: string | null, context?: HistoryEntry[]) {
	const branch: HistoryEntry[] = [];
	let entry = leafId ? byId.get(leafId) : undefined;
	while (entry) { branch.push(entry); entry = entry.parentId ? byId.get(entry.parentId) : undefined; }
	branch.reverse();
	const entries = context ?? branch;
	const messages: ChatMessage[] = [];
	const entryIds: string[] = [];
	for (const entry of entries) for (const message of entry.messages) {
		messages.push(message);
		entryIds.push(entry.id);
	}
	return { messages, entryIds,
		prunedToolCallIds: new Set(branch.findLast((entry) => entry.prunedToolCallIds !== undefined)?.prunedToolCallIds ?? []),
	};
}
