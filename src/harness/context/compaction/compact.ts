import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { convertToLlm } from "../convert.ts";
import { combineUsage } from "../../models/requests/usage.ts";
import { formatFileOperations, serializeConversation, type FileLists } from "./conversation.ts";
import type { CompactionPreparation } from "./prepare.ts";
import { summarize, type SummaryRequest } from "./summary.ts";

export interface CompactionResult {
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	estimatedTokensAfter?: number;
	usage: Usage;
	details: FileLists;
}

const SUMMARIZATION_PROMPT = `Summarize the current task state, not the conversation history.

If a previous summary exists, update it with the new messages.
Keep prior constraints and unresolved requests unless later messages change or resolve them. Apply corrections and remove obsolete details.

Keep information that affects how the next agent should proceed or would be costly to recover.
Omit duplicates, routine narration, redundant tool output, and recoverable code.

Use these sections in order. Omit empty sections.

## Goal
Active user requests, intended outcomes, and acceptance criteria.

## Constraints
Requirements, preferences, prohibitions, scope limits, and approval conditions. Preserve their original meaning and strength.

## Progress
Completed changes and their effects, verification results and gaps, ongoing work, and blockers.

## Decisions & Findings
Key decisions and rationale, established facts, unresolved hypotheses, and failed approaches worth avoiding.

## Next Steps
Pending actions in order. Distinguish agreed steps from suggestions.`;

const TURN_PREFIX_SUMMARIZATION_PROMPT = `Summarize the beginning of an ongoing turn. Later messages will follow this checkpoint verbatim.

Keep only what is needed to understand and continue the work. Do not infer later events or assume completion.

Use these sections in order. Omit empty sections.

## Request
The user's request, active constraints, and corrections.

## Progress
Actions taken, results, decisions, and relevant findings.

## Continuation Context
Current focus, unresolved issues, and details needed to interpret the following messages.`;

export async function compact(preparation: CompactionPreparation, request: SummaryRequest): Promise<CompactionResult> {
	const { firstKeptEntryId, plan, tokensBefore, previousSummary, details } = preparation;
	const focus = request.customInstructions ? `\n\nAdditional focus: ${request.customInstructions}` : "";
	const finish = (text: string, usage: Usage): CompactionResult => ({
		summary: text + formatFileOperations(details), firstKeptEntryId, tokensBefore, usage, details,
	});
	const prefix = (messages: AgentMessage[]) => {
		const conversation = serializeConversation(convertToLlm(messages));
		return summarize(`${conversation}\n\n${TURN_PREFIX_SUMMARIZATION_PROMPT}${focus}`, "Turn prefix summarization", request);
	};
	const join = (history: string | undefined, text: string) =>
		`${history ? history + "\n\n---\n\n" : ""}**Turn Context (split turn):**\n\n${text}`;
	if (plan.kind === "prefix") {
		const result = await prefix(plan.prefix);
		return finish(join(previousSummary, result.text), result.usage);
	}
	const conversation = serializeConversation(convertToLlm(plan.history));
	const previous = previousSummary ? `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n` : "";
	const history = await summarize(`${previous}${conversation}\n\n${SUMMARIZATION_PROMPT}${focus}`, "Summarization", request);
	if (plan.kind === "history") return finish(history.text, history.usage);
	const turn = await prefix(plan.prefix);
	return finish(join(history.text, turn.text), combineUsage(history.usage, turn.usage));
}
