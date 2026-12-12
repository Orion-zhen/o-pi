import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { convertToLlm } from "../convert.ts";
import type { SessionManager } from "../../session/history/manager.ts";
import { projectContextEntry } from "../../session/history/projection.ts";
import type { ContextEditEntry, SessionEntry } from "../../session/history/types.ts";
import { estimateTokens } from "../budget.ts";
import { computeFileLists, createFileOps, extractFileOpsFromMessage, formatFileOperations, restoreFileOps, serializeConversation } from "./conversation.ts";
import { summarize, type SummaryRequest } from "./summary.ts";

export function branchToSummarize(session: SessionManager, oldLeafId: string | null, newLeafId: string | null) {
	if (!oldLeafId) return [];
	const target = new Set(newLeafId ? session.getBranch(newLeafId).map(entry => entry.id) : []);
	return session.getBranch(oldLeafId).filter(entry => !target.has(entry.id));
}

function prepareBranchEntries(entries: SessionEntry[], tokenBudget: number) {
	const messages: AgentMessage[] = [];
	const fileOps = createFileOps();
	let totalTokens = 0;
	const edits = new Map<string, ContextEditEntry>();
	for (const entry of entries) {
		if (entry.type === "branch_summary") restoreFileOps(entry, fileOps);
		if (entry.type === "context_edit") edits.set(entry.targetId, entry);
	}
	for (const entry of entries.toReversed()) {
		// 压缩条目可能同时带有 system 快照，只把摘要发给模型。
		const message = projectContextEntry(entry, edits.get(entry.id)).findLast(m => m.role !== "toolResult");
		if (!message) continue;

		extractFileOpsFromMessage(message, fileOps);

		const tokens = estimateTokens(message);

		if (tokenBudget > 0 && totalTokens + tokens > tokenBudget) {
			if ((entry.type === "compaction" || entry.type === "branch_summary") && totalTokens < tokenBudget * 0.9) {
				messages.unshift(message);
			}
			break;
		}

		messages.unshift(message);
		totalTokens += tokens;
	}

	return { messages, fileOps };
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
1. [What should happen next to continue this work]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

export async function generateBranchSummary(entries: SessionEntry[], options: SummaryRequest & { reserveTokens: number; replaceInstructions?: boolean }) {
	const { model, customInstructions, replaceInstructions, reserveTokens } = options;
	const contextWindow = model.contextWindow || 128000;
	const tokenBudget = contextWindow - reserveTokens;

	const { messages, fileOps } = prepareBranchEntries(entries, tokenBudget);

	if (messages.length === 0) {
		return { summary: "No content to summarize", details: { readFiles: [], modifiedFiles: [] } };
	}

	const llmMessages = convertToLlm(messages);
	const conversationText = serializeConversation(llmMessages);

	let instructions: string;
	if (replaceInstructions && customInstructions) {
		instructions = customInstructions;
	} else if (customInstructions) {
		instructions = `${BRANCH_SUMMARY_PROMPT}\n\nAdditional focus: ${customInstructions}`;
	} else {
		instructions = BRANCH_SUMMARY_PROMPT;
	}
	const promptText = `<conversation>\n${conversationText}\n</conversation>\n\n${instructions}`;

	const { text, usage } = await summarize(promptText, "Branch summarization", options);
	const { readFiles, modifiedFiles } = computeFileLists(fileOps);
	const summary = BRANCH_SUMMARY_PREAMBLE + text + formatFileOperations(readFiles, modifiedFiles);
	return { summary, usage, details: { readFiles, modifiedFiles } };
}
