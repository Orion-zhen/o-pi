import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { sessionEntryToContextMessages } from "../../session/history/projection.ts";
import type { ProjectedSessionEntry, SessionProjection } from "../../session/history/types.ts";
import { estimateProjectedContextTokens, estimateTokens } from "../budget.ts";
import { collectFiles, formatFileOperations, summaryFiles, type FileLists } from "./conversation.ts";

function summaryMessages(entry: ProjectedSessionEntry) {
	return entry.messages.filter(message => message.role !== "system");
}

function isTurnStartMessage(message: AgentMessage): boolean {
	return message.role === "user" || message.role === "bashExecution" || message.role === "custom" ||
		message.role === "branchSummary" || message.role === "compactionSummary";
}

function isCutPointMessage(message: AgentMessage): boolean {
	return message.role === "assistant" || isTurnStartMessage(message);
}

type SummaryPlan =
	| { kind: "history"; history: AgentMessage[] }
	| { kind: "prefix"; prefix: AgentMessage[] }
	| { kind: "both"; history: AgentMessage[]; prefix: AgentMessage[] };

export interface CompactionPreparation {
	firstKeptEntryId: string;
	tokensBefore: number;
	previousSummary: string | undefined;
	plan: SummaryPlan;
	details: FileLists;
}

// 失败回复已被重试流程隐藏，避免把它当成需要保留的最后一轮。
function recoveryStart(suffix: ProjectedSessionEntry[]) {
	if (suffix.some(entry => entry.sourceEntry.type === "compaction" || entry.messages.length)) return;
	if (!suffix.some(({ sourceEntry }) => sourceEntry.type === "message" && sourceEntry.message.role === "assistant")) return;
	const omitted = new Set(suffix.filter(entry => sessionEntryToContextMessages(entry.sourceEntry).length).map(entry => entry.sourceEntry.id));
	for (const { sourceEntry } of suffix) {
		if (sourceEntry.type === "context_edit" && sourceEntry.replacement !== null && !omitted.has(sourceEntry.targetId)) return;
	}
	return suffix[0];
}

function findProjectedCutPoint(entries: ProjectedSessionEntry[], keepRecentTokens: number) {
	let firstKept: ProjectedSessionEntry | undefined;
	let tokens = 0;
	let exceededBudget = false;
	for (const entry of entries.toReversed()) {
		// 保留区间不能从工具结果开始。若末尾只有结果，向前保留对应调用。
		if (entry.messages.some(isCutPointMessage)) firstKept = entry;
		for (const message of entry.messages) tokens += estimateTokens(message);
		exceededBudget = tokens > 0 && tokens >= keepRecentTokens;
		if (exceededBudget && firstKept) break;
	}
	if (!firstKept) return;

	const cutIndex = entries.indexOf(firstKept);
	const before = entries.slice(0, cutIndex);
	const next = exceededBudget && recoveryStart(entries.slice(cutIndex + 1));
	if (next) {
		before.push(firstKept);
		firstKept = next;
	} else {
		let previous = before.at(-1);
		while (previous && previous.sourceEntry.type !== "compaction" && !previous.messages.length) {
			firstKept = previous;
			before.pop();
			previous = before.at(-1);
		}
	}
	// 若截断点落在一轮中间，单独摘要该轮开头。没有轮次起点时全部归入历史。
	const startsTurn = firstKept.messages.some(isTurnStartMessage);
	const turnStart = startsTurn ? before.length : before.findLastIndex(entry => entry.messages.some(isTurnStartMessage));
	return { firstKeptEntryId: firstKept.sourceEntry.id, before, historyEnd: turnStart < 0 ? before.length : turnStart };
}

export function prepareCompaction(
	projection: SessionProjection,
	settings: { keepRecentTokens: number },
): CompactionPreparation | undefined {
	if (projection.branch.at(-1)?.type === "compaction") return;
	const projectedEntries = projection.entries;

	const first = projectedEntries[0]?.sourceEntry;
	const previous = first?.type === "compaction" ? first : undefined;
	const cutPoint = findProjectedCutPoint(previous ? projectedEntries.slice(1) : projectedEntries, settings.keepRecentTokens);
	if (!cutPoint) return;
	const { firstKeptEntryId, before, historyEnd } = cutPoint;
	const history = before.slice(0, historyEnd).flatMap(summaryMessages);
	const prefix = before.slice(historyEnd).flatMap(summaryMessages);
	if (!history.length && !prefix.length) return;
	const plan: SummaryPlan = !history.length ? { kind: "prefix", prefix }
		: !prefix.length ? { kind: "history", history } : { kind: "both", history, prefix };

	let previousSummary = previous?.summary;
	const files = previous && summaryFiles(previous);
	if (files && previousSummary) {
		// 只移除与结构化记录完全一致的自生成尾注，不解析摘要正文。
		const footer = formatFileOperations(files);
		if (footer && previousSummary.endsWith(footer)) previousSummary = previousSummary.slice(0, -footer.length);
	}
	return {
		firstKeptEntryId, plan, previousSummary,
		tokensBefore: estimateProjectedContextTokens(projection),
		details: collectFiles(history.concat(prefix), files ? [files] : []),
	};
}
