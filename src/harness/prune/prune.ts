import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../config/values.ts";

export const PRUNE_STATE = "prune";

export type PruneState =
	| { operation: "prune"; toolCallIds: string[]; previousToolCallIds: string[] }
	| { operation: "restore"; toolCallIds: string[]; restoredEntryId: string };

type PruneEntry = PruneState & { entryId: string };

function isIdList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === "string");
}

export function readPruneEntry(entry: SessionEntry | undefined): PruneEntry | undefined {
	if (entry?.type !== "custom" || entry.customType !== PRUNE_STATE || !isRecord(entry.data)) return undefined;
	const { operation, toolCallIds, previousToolCallIds, restoredEntryId } = entry.data;
	if (!isIdList(toolCallIds)) return undefined;
	if (operation === "prune" && isIdList(previousToolCallIds)) return { entryId: entry.id, operation, toolCallIds, previousToolCallIds };
	if (operation === "restore" && typeof restoredEntryId === "string") return { entryId: entry.id, operation, toolCallIds, restoredEntryId };
	return undefined;
}

function* pruneHistory(entries: readonly SessionEntry[]): Generator<PruneEntry, undefined> {
	for (let i = entries.length - 1; i >= 0; i--) {
		const state = readPruneEntry(entries[i]);
		if (state) yield state;
	}
}

export function latestPruneEntry(entries: readonly SessionEntry[]) {
	return pruneHistory(entries).next().value;
}

export function findRestorablePruneState(entries: readonly SessionEntry[]) {
	const restored = new Set<string>();
	for (const state of pruneHistory(entries)) {
		if (state.operation === "restore") restored.add(state.restoredEntryId);
		else if (!restored.has(state.entryId)) return state;
	}
	return undefined;
}

export function newlyHiddenToolCallIds(checkpoint: Extract<PruneState, { operation: "prune" }>): string[] {
	const previous = new Set(checkpoint.previousToolCallIds);
	return checkpoint.toolCallIds.filter(id => !previous.has(id));
}

export function hiddenToolCallIds(entries: readonly SessionEntry[]): Set<string> {
	return new Set(latestPruneEntry(entries)?.toolCallIds);
}

export function findCompletedToolCallIds(messages: readonly AgentMessage[], excluded?: ReadonlySet<string>): Set<string> {
	const results = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult" && !excluded?.has(message.toolCallId)) results.add(message.toolCallId);
	}
	const completed = new Set<string>();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type === "toolCall" && results.has(block.id)) completed.add(block.id);
		}
	}
	return completed;
}

export function findVisibleToolCallIds(messages: readonly AgentMessage[], entries: readonly SessionEntry[]): Set<string> {
	return findCompletedToolCallIds(messages, hiddenToolCallIds(entries));
}

export interface PruneSummary {
	removedAssistantMessages: number;
	removedToolCalls: number;
	removedToolResults: number;
}

export function pruneToolTransactions(messages: AgentMessage[], ids: ReadonlySet<string>) {
	const summary: PruneSummary = { removedAssistantMessages: 0, removedToolCalls: 0, removedToolResults: 0 };
	if (!ids.size) return { messages, summary };
	const pruned: AgentMessage[] = [];
	for (const message of messages) {
		if (message.role === "toolResult" && ids.has(message.toolCallId)) {
			summary.removedToolResults++;
			continue;
		}
		if (message.role !== "assistant") {
			pruned.push(message);
			continue;
		}
		let content = message.content.filter(block => block.type !== "toolCall" || !ids.has(block.id));
		const removed = message.content.length - content.length;
		if (!removed) {
			pruned.push(message);
			continue;
		}
		summary.removedToolCalls += removed;
		if (!content.some(block => block.type === "toolCall")) content = content.filter(block => block.type !== "thinking");
		if (content.length) pruned.push({ ...message, content });
		else summary.removedAssistantMessages++;
	}
	return { messages: pruned, summary };
}

export function applyPersistedToolPruning(messages: AgentMessage[], entries: readonly SessionEntry[]): AgentMessage[] {
	return pruneToolTransactions(messages, hiddenToolCallIds(entries)).messages;
}
