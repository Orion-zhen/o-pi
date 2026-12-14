import { sessionEntryToContextMessages } from "../../harness/context/messages.ts";
import type { SessionEntry } from "../../harness/session/history/types.ts";
import type { SessionManager } from "../../harness/session/history/manager.ts";
import { readPruneEntry } from "../../harness/context/prune/state.ts";
import type { HistoryEntry, ChatMessage, NestedCallsView } from "../../protocol/messages.ts";
import type { AttachmentStore } from "./attachment-store.ts";
import { NestedMutationPath, nestedCallsWithWrites, restoreNestedMutations } from "./nested-mutations.ts";

function entryMessages(entry: SessionEntry, payloads: AttachmentStore, nestedCalls: NestedCallsView | undefined): ChatMessage[] {
	return sessionEntryToContextMessages(entry).map(message => {
		const projected = payloads.message(message);
		if (message.role === "toolResult") payloads.releaseResult(message.toolCallId);
		return projected.role === "toolResult" && nestedCalls ? { ...projected, nestedCalls } : projected;
	});
}

export function projectBranchMessages(branch: readonly SessionEntry[], payloads: AttachmentStore): ChatMessage[] {
	const path = new NestedMutationPath(payloads);
	return branch.flatMap(entry => {
		path.enter(entry);
		const calls = nestedCallsWithWrites(entry);
		return entryMessages(entry, payloads, calls && path.restore(calls));
	});
}

/** 每个执行实例独享历史。条目只追加，标签可更新，切换分支只改变叶节点。 */
export class TranscriptHistory {
	private value: { entries: HistoryEntry[]; contextEntryIds: string[] } = { entries: [], contextEntryIds: [] };
	private leafId: string | null = null;

	constructor(private payloads: AttachmentStore, private onAppend?: (entries: SessionEntry[]) => void) {}

	project(manager: SessionManager) {
		const leafId = manager.getLeafId();
		const previous = this.value;
		const appended = manager.getEntryCount() !== previous.entries.length;
		if (!appended && this.leafId === leafId) return previous;

		let entries = previous.entries;
		if (appended) {
			const source = manager.getEntries();
			entries = this.projectEntries(source, id => manager.getLabel(id));
			this.onAppend?.(source);
		}
		const ids = manager.buildContextEntries().map(entry => entry.id);
		const unchanged = ids.length === previous.contextEntryIds.length && ids.every((id, index) => id === previous.contextEntryIds[index]);
		this.leafId = leafId;
		this.value = { entries, contextEntryIds: unchanged ? previous.contextEntryIds : ids };
		return this.value;
	}

	projectEntries(source: SessionEntry[], getLabel: (id: string) => string | undefined) {
		const previous = this.value.entries;
		const nested = restoreNestedMutations(source, previous.length, this.payloads);
		return source.map((entry, index): HistoryEntry => {
			const label = getLabel(entry.id);
			const cached = previous[index];
			if (cached) return cached.label === label ? cached : { ...cached, label };
			const pruned = readPruneEntry(entry);
			return { id: entry.id, parentId: entry.parentId, type: entry.type, timestamp: entry.timestamp, label,
				messages: entryMessages(entry, this.payloads, nested.get(entry.id)),
				...(pruned ? { prunedToolCallIds: pruned.toolCallIds } : {}),
			};
		});
	}
}
