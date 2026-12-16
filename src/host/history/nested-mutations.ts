import type { SessionEntry } from "../../harness/session/history/types.ts";
import { isRecord } from "../../harness/platform/record.ts";
import type { NestedCallView, NestedCallsView } from "../../protocol/messages.ts";
import type { AttachmentStore } from "./attachment-store.ts";

import { NESTED_MUTATION_ENTRY, type NestedMutation } from "../../harness/session/history/nested-mutation.ts";

function isSuccessfulWrite(call: NestedCallView) {
	return call.status === "ok" && (call.name === "write" || call.name === "edit");
}

export function nestedCallsWithWrites(entry: SessionEntry) {
	if (entry.type !== "message" || entry.message.role !== "toolResult") return;
	const nested = entry.message.nestedCalls;
	if (nested?.calls.some(isSuccessfulWrite)) return nested;
}

function parseMutation(value: unknown): NestedMutation | undefined {
	if (!isRecord(value) || typeof value.toolCallId !== "string"
		|| (value.toolName !== "write" && value.toolName !== "edit") || typeof value.diff !== "string") return undefined;
	return { toolCallId: value.toolCallId, toolName: value.toolName, diff: value.diff };
}

export class NestedMutationPath {
	private mutations = new Map<string, NestedMutation>();
	constructor(private payloads: AttachmentStore) {}

	enter(entry: SessionEntry) {
		if (entry.type !== "custom" || entry.customType !== NESTED_MUTATION_ENTRY) return;
		const mutation = parseMutation(entry.data);
		if (!mutation) return;
		const previous = this.mutations.get(mutation.toolCallId);
		this.mutations.set(mutation.toolCallId, mutation);
		return () => {
			if (previous) this.mutations.set(mutation.toolCallId, previous);
			else this.mutations.delete(mutation.toolCallId);
		};
	}

	restore(nestedCalls: NestedCallsView): NestedCallsView {
		return { ...nestedCalls, calls: nestedCalls.calls.map(call => {
			if (!isSuccessfulWrite(call)) return call;
			const mutation = this.mutations.get(call.id);
			return mutation?.toolName === call.name
				? { ...call, output: this.payloads.output(call.name, { content: [], details: { diff: mutation.diff } }) } : call;
		}) };
	}
}

/** 一次遍历恢复未缓存的结果，离开分支时撤销索引变更，避免同名调用串入其他分支。 */
export function restoreNestedMutations(entries: readonly SessionEntry[], offset: number, payloads: AttachmentStore) {
	const targets = new Map<string, NestedCallsView>();
	for (const entry of entries.slice(offset)) {
		const calls = nestedCallsWithWrites(entry);
		if (calls) targets.set(entry.id, calls);
	}
	if (!targets.size) return targets;
	const ids = new Set(entries.map(entry => entry.id));
	const children = Map.groupBy(entries, entry => entry.parentId && ids.has(entry.parentId) ? entry.parentId : null);
	const path = new NestedMutationPath(payloads);
	const pending: (SessionEntry | (() => void))[] = children.get(null) ?? [];
	while (true) {
		const entry = pending.pop();
		if (!entry) return targets;
		if (typeof entry === "function") { entry(); continue; }
		const undo = path.enter(entry);
		if (undo) pending.push(undo);
		const nestedCalls = targets.get(entry.id);
		if (nestedCalls) targets.set(entry.id, path.restore(nestedCalls));
		for (const child of children.get(entry.id) ?? []) pending.push(child);
	}
}
