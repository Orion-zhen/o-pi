import type { Usage } from "@earendil-works/pi-ai";
import { convertToLlm } from "../../../session/convert.ts";
import { combineUsage } from "../usage-totals.ts";
import { computeFileLists, formatFileOperations, serializeConversation } from "./conversation.ts";
import type { CompactionPreparation } from "./prepare.ts";
import { summarize, type SummaryRequest } from "./summary.ts";

export interface CompactionResult {
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	estimatedTokensAfter?: number;
	usage?: Usage;
	details: ReturnType<typeof computeFileLists>;
}

const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_INSTRUCTIONS = `Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

${UPDATE_SUMMARIZATION_INSTRUCTIONS}`;

const TURN_PREFIX_SUMMARIZATION_PROMPT = `The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.`;

export async function compact(preparation: CompactionPreparation, request: SummaryRequest): Promise<CompactionResult> {
	const { firstKeptEntryId, messagesToSummarize, turnPrefixMessages, tokensBefore, previousSummary, fileOps } = preparation;
	const focus = request.customInstructions ? `\n\nAdditional focus: ${request.customInstructions}` : "";
	let summary = previousSummary ?? "No prior history.";
	let usage: Usage | undefined;
	if (messagesToSummarize.length) {
		const conversation = serializeConversation(convertToLlm(messagesToSummarize));
		let prompt = `<conversation>\n${conversation}\n</conversation>\n\n`;
		if (previousSummary) prompt += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`;
		prompt += previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
		const result = await summarize(prompt + focus, "Summarization", request);
		summary = result.text;
		usage = result.usage;
	}
	if (turnPrefixMessages.length) {
		const conversation = serializeConversation(convertToLlm(turnPrefixMessages));
		const prompt = `# Conversation\n${conversation}\n\n# Instructions\n${TURN_PREFIX_SUMMARIZATION_PROMPT}${focus}`;
		const result = await summarize(prompt, "Turn prefix summarization", request);
		summary += `\n\n---\n\n**Turn Context (split turn):**\n\n${result.text}`;
		usage = usage ? combineUsage(usage, result.usage) : result.usage;
	}
	const details = computeFileLists(fileOps);
	summary += formatFileOperations(details.readFiles, details.modifiedFiles);
	return { summary, firstKeptEntryId, tokensBefore, ...(usage && { usage }), details };
}
