import type { ApprovalPort } from "../../../session/contracts.ts";
import type { DialogOptions, GateContext } from "../../../session/tools/context.ts";
import { recordModelUsage } from "../../../observability/stats/background-usage.ts";
import type { ApprovalAnswer } from "../runtime/interaction.ts";
import type { GatePrompt } from "./dialog-types.ts";
import { prepareReview } from "./prepare.ts";
import type { ReviewPlan } from "./timing.ts";

export type ApprovalPresentation = Pick<GatePrompt, "request" | "decision" | "options"> & DialogOptions & {
	review?: ReviewPlan | undefined;
	sudoToolCallId?: string | undefined;
};
export type ApprovalPresenter = (prompt: ApprovalPresentation) => Promise<ApprovalAnswer>;

export async function showGatePrompt(pi: ApprovalPort, ctx: GateContext, present: ApprovalPresenter,
	prompt: GatePrompt, historyId: string, signal: AbortSignal | undefined, sudoToolCallId?: string): Promise<ApprovalAnswer> {
	const { request, decision, options, id, label } = prompt;
	const opts = { ...(signal && { signal }), ...(prompt.timeout !== undefined && { timeout: prompt.timeout }) };
	let answer: ApprovalAnswer | undefined;
	pi.onApproval({ type: "requested", toolCallId: id, toolName: request.tool });
	try {
		const review = prepareReview(ctx, prompt.review, historyId, request, decision, message => recordModelUsage(pi, "approval_review", message));
		const displayed = label ? { ...request, cwd: `${label}:${request.cwd}` } : request;
		answer = await present({ request: displayed, decision, options, ...opts, review, sudoToolCallId });
		return answer;
	} finally {
		pi.onApproval({ type: "resolved", toolCallId: id,
			outcome: answer?.kind === "approved" || answer?.kind === "remember" ? "approved" : "denied" });
	}
}
