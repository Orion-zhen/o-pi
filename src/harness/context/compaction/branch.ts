import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { convertToLlm } from "../convert.ts";
import type { SessionManager } from "../../session/history/manager.ts";
import type { NavigationSummary } from "../../session/navigation-summary.ts";
import { projectContextEntry } from "../messages.ts";
import type { ContextEditEntry, SessionEntry } from "../../session/history/types.ts";
import { estimateTokens } from "../budget.ts";
import { collectFiles, formatFileOperations, serializeConversation, summaryFiles, type FileLists } from "./conversation.ts";
import { summarize, type SummaryRequest } from "./summary.ts";

export function branchToSummarize(session: SessionManager, oldLeafId: string | null, newLeafId: string | null) {
	if (!oldLeafId) return [];
	const target = new Set(newLeafId ? session.getBranch(newLeafId).map(entry => entry.id) : []);
	return session.getBranch(oldLeafId).filter(entry => !target.has(entry.id));
}

function prepareBranchEntries(entries: SessionEntry[], tokenBudget: number) {
	const messages: AgentMessage[] = [];
	const previous: FileLists[] = [];
	let totalTokens = 0;
	const edits = new Map<string, ContextEditEntry>();
	for (const entry of entries) {
		if (entry.type === "branch_summary") previous.push(summaryFiles(entry));
		if (entry.type === "context_edit") edits.set(entry.targetId, entry);
	}
	for (const entry of entries.toReversed()) {
		// 压缩条目可能同时带有 system 快照，只把摘要发给模型。
		const message = projectContextEntry(entry, edits.get(entry.id)).at(-1);
		if (!message) continue;

		// 工具结果只用于确认文件操作，不发送给分支摘要模型。
		const tokens = message.role === "toolResult" ? 0 : estimateTokens(message);

		if (totalTokens + tokens > tokenBudget) {
			if ((entry.type === "compaction" || entry.type === "branch_summary") && totalTokens < tokenBudget * 0.9) {
				messages.push(message);
			}
			break;
		}

		messages.push(message);
		totalTokens += tokens;
	}

	messages.reverse();
	return { messages: messages.filter(message => message.role !== "toolResult"), details: collectFiles(messages, previous) };
}

const BRANCH_SUMMARY_PREAMBLE = `The user explored a different conversation branch before returning here.
Summary of that exploration:

`;

const BRANCH_SUMMARY_PROMPT = `Create a structured summary of this conversation branch for context when returning later.

Use this EXACT format:

## Goal
[What was the user trying to accomplish in this branch?]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Work that was started but not finished]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [What should happen next to continue this work]`;

interface BranchSummaryPlan {
	entries: SessionEntry[];
	instructions: Exclude<NavigationSummary, { kind: "none" }>;
	reserveTokens: number;
}

export async function generateBranchSummary({ entries, instructions, reserveTokens }: BranchSummaryPlan, request: SummaryRequest) {
	const { contextWindow } = request.model;
	const tokenBudget = contextWindow - reserveTokens;
	if (tokenBudget <= 0) throw new Error(`branch_summary.reserve_tokens (${reserveTokens}) must be less than the model context window (${contextWindow}).`);

	const { messages, details } = prepareBranchEntries(entries, tokenBudget);

	if (messages.length === 0) {
		return { summary: "No content to summarize", details: { readFiles: [], modifiedFiles: [] } };
	}

	const llmMessages = convertToLlm(messages);
	const conversationText = serializeConversation(llmMessages);

	const prompt = instructions.kind === "replace" ? instructions.text
		: instructions.kind === "append" ? `${BRANCH_SUMMARY_PROMPT}\n\nAdditional focus: ${instructions.text}`
		: BRANCH_SUMMARY_PROMPT;
	const promptText = `${conversationText}\n\n${prompt}`;

	const { text, usage } = await summarize(promptText, "Branch summarization", request);
	const summary = BRANCH_SUMMARY_PREAMBLE + text + formatFileOperations(details);
	return { summary, usage, details };
}
