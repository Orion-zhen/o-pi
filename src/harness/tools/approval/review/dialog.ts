import type { ApprovalPort } from "../../../session/contracts.ts";
import type { GateContext } from "../../../session/tools/context.ts";
import { recordModelUsage } from "../../../observability/stats/background-usage.ts";
import { APPROVAL_STATUS_CHANNEL, type ApprovalStatusEvent } from "../events.ts";
import type { ApprovalAnswer, ApprovalInteraction } from "../runtime/interaction.ts";
import type { GatePrompt } from "./dialog-types.ts";
import { prepareReview } from "./prepare.ts";

export type ApprovalPresentationArgs = [...Required<Parameters<ApprovalInteraction>>, sudoToolCallId?: string | undefined];
export type ApprovalPresenter = (...args: ApprovalPresentationArgs) => Promise<ApprovalAnswer>;

export async function showGatePrompt(pi: ApprovalPort, ctx: GateContext, present: ApprovalPresenter,
	prompt: GatePrompt, historyId: string, signal: AbortSignal | undefined, sudoToolCallId?: string): Promise<ApprovalAnswer> {
	const { request, decision, options, id, label } = prompt;
	const opts = { ...(signal && { signal }), ...(prompt.timeout !== undefined && { timeout: prompt.timeout }) };
	let answer: ApprovalAnswer | undefined;
	pi.events.emit(APPROVAL_STATUS_CHANNEL, { type: "requested", toolCallId: id, toolName: request.tool } satisfies ApprovalStatusEvent);
	try {
		const review = prepareReview(ctx, prompt.review, historyId, request, decision, message => recordModelUsage(pi, "approval_review", message));
		const displayed = label ? { ...request, cwd: `${label}:${request.cwd}` } : request;
		answer = await present(displayed, decision, options, { ...opts, review }, sudoToolCallId);
		return answer;
	} finally {
		pi.events.emit(APPROVAL_STATUS_CHANNEL, { type: "resolved", toolCallId: id,
			outcome: answer?.kind === "approved" || answer?.kind === "remember" ? "approved" : "denied" } satisfies ApprovalStatusEvent);
	}
}
