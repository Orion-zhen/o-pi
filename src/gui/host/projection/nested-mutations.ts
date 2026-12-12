import type { SessionEntry } from "../../../harness/session/history/types.ts";
import type { GuiNestedCalls } from "../../shared/messages/types.ts";
import type { GuiPayloads } from "./payloads.ts";

import { NESTED_MUTATION_ENTRY, type NestedMutation } from "../../../harness/session/history/nested-mutation.ts";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMutation(value: unknown): NestedMutation | undefined {
	if (!record(value) || typeof value.toolCallId !== "string"
		|| (value.toolName !== "write" && value.toolName !== "edit") || typeof value.diff !== "string") return undefined;
	return { toolCallId: value.toolCallId, toolName: value.toolName, diff: value.diff };
}

export class NestedMutationPath {
	private mutations = new Map<string, NestedMutation>();
	constructor(private payloads: GuiPayloads) {}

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

	restore(nestedCalls: GuiNestedCalls): GuiNestedCalls {
		return { ...nestedCalls, calls: nestedCalls.calls.map(call => {
			const mutation = this.mutations.get(call.id);
			return mutation && mutation.toolName === call.name && call.status === "ok"
				? { ...call, output: this.payloads.output(call.name, { content: [], details: { diff: mutation.diff } }) } : call;
		}) };
	}
}

/** 一次遍历恢复未缓存的结果，离开分支时撤销索引变更，避免同名调用串入其他分支。 */
export function restoreNestedMutations(entries: readonly SessionEntry[], targets: ReadonlyMap<string, GuiNestedCalls>, payloads: GuiPayloads): Map<string, GuiNestedCalls> {
	const restored = new Map<string, GuiNestedCalls>();
	if (!targets.size) return restored;
	const ids = new Set(entries.map((entry) => entry.id));
	const children = new Map<string | null, SessionEntry[]>();
	for (const entry of entries) {
		const parent = entry.parentId && ids.has(entry.parentId) ? entry.parentId : null;
		const siblings = children.get(parent);
		if (siblings) siblings.push(entry);
		else children.set(parent, [entry]);
	}
	const path = new NestedMutationPath(payloads);
	const pending: (SessionEntry | (() => void))[] = [...children.get(null) ?? []].reverse();
	while (true) {
		const entry = pending.pop();
		if (!entry) break;
		if (typeof entry === "function") { entry(); continue; }
		const undo = path.enter(entry);
		if (undo) pending.push(undo);
		const nestedCalls = targets.get(entry.id);
		if (nestedCalls) restored.set(entry.id, path.restore(nestedCalls));
		for (const child of [...children.get(entry.id) ?? []].reverse()) pending.push(child);
	}
	return restored;
}
