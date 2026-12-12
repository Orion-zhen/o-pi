import { sessionEntryToContextMessages } from "../../../harness/session/history/projection.ts";
import type { SessionEntry } from "../../../harness/session/history/types.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import { readPruneEntry } from "../../../harness/context/prune/state.ts";
import type { GuiEntry, GuiMessage, GuiNestedCalls } from "../messages/types.ts";
import type { GuiPayloads } from "./payloads.ts";
import { NestedMutationPath, restoreNestedMutations } from "./nested-mutations.ts";

function entryNestedCalls(entry: SessionEntry) {
	return entry.type === "message" && entry.message.role === "toolResult" ? entry.message.nestedCalls : undefined;
}

function entryMessages(entry: SessionEntry, payloads: GuiPayloads, nestedCalls: GuiNestedCalls | undefined): GuiMessage[] {
	return sessionEntryToContextMessages(entry).map(message => {
		const projected = payloads.message(message);
		if (message.role === "toolResult") payloads.releaseResult(message.toolCallId);
		return projected.role === "toolResult" && nestedCalls ? { ...projected, nestedCalls } : projected;
	});
}

export function projectBranchMessages(branch: readonly SessionEntry[], payloads: GuiPayloads): GuiMessage[] {
	const path = new NestedMutationPath(payloads);
	return branch.flatMap(entry => {
		path.enter(entry);
		const calls = entryNestedCalls(entry);
		return entryMessages(entry, payloads, calls && path.restore(calls));
	});
}

type HistoryView = Pick<SessionManager, "getHeader" | "getEntryCount" | "getLeafId" | "getEntries" | "getLabel" | "buildContextEntries">;

/** 会话条目不可变，标签单独更新。历史正文投影一次，所有客户端共用。 */
export class GuiHistory {
	private cache = new WeakMap<SessionEntry, GuiEntry>();
	private entries: GuiEntry[] = [];
	private contextEntryIds: string[] = [];
	private previous: {
		manager: HistoryView;
		header: ReturnType<SessionManager["getHeader"]>;
		count: number;
		leafId: string | null;
		value: { entries: GuiEntry[]; contextEntryIds: string[] };
	} | undefined;

	constructor(private payloads: GuiPayloads) {}

	project(manager: HistoryView) {
		const header = manager.getHeader();
		const count = manager.getEntryCount();
		const leafId = manager.getLeafId();
		const previous = this.previous;
		// 标签和上下文编辑也会追加条目，重载则更换 header。分支切换单独比较叶节点。
		if (previous?.manager === manager && previous.header === header && previous.count === count && previous.leafId === leafId)
			return previous.value;
		const entries = this.projectEntries(manager.getEntries(), id => manager.getLabel(id));
		if (entries.length !== this.entries.length || entries.some((entry, index) => entry !== this.entries[index])) this.entries = entries;
		const ids = manager.buildContextEntries().map((entry) => entry.id);
		if (ids.length !== this.contextEntryIds.length || ids.some((id, index) => id !== this.contextEntryIds[index])) this.contextEntryIds = ids;
		const value = { entries: this.entries, contextEntryIds: this.contextEntryIds };
		this.previous = { manager, header, count, leafId, value };
		return value;
	}

	projectEntries(source: SessionEntry[], getLabel: (id: string) => string | undefined) {
		const targets = new Map<string, GuiNestedCalls>();
		for (const entry of source) {
			if (this.cache.has(entry)) continue;
			const calls = entryNestedCalls(entry);
			if (calls) targets.set(entry.id, calls);
		}
		const nested = restoreNestedMutations(source, targets, this.payloads);
		return source.map((entry) => {
			const label = getLabel(entry.id);
			let value = this.cache.get(entry);
			if (!value) {
				const pruned = readPruneEntry(entry);
				value = { id: entry.id, parentId: entry.parentId, type: entry.type, timestamp: entry.timestamp, label,
					messages: entryMessages(entry, this.payloads, nested.get(entry.id)),
					...(pruned ? { prunedToolCallIds: pruned.toolCallIds } : {}),
				};
			} else if (value.label !== label) value = { ...value, label };
			this.cache.set(entry, value);
			return value;
		});
	}
}
