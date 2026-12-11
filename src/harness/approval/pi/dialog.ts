import type { GateContext } from "../../runtime/session/tool-context.ts";
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { canPresent, type Presenter } from "../../presentation/presenter.ts";
import { recordModelUsage } from "../../stats/background-usage.ts";
import { APPROVAL_STATUS_CHANNEL, type ApprovalStatusEvent } from "../events.ts";
import { finishApprovalChoice, formatApprovalPrompt } from "../presentation.ts";
import type { ApprovalAnswer, ApprovalInteraction } from "../runtime/interaction.ts";
import type { GatePrompt } from "../dialog-types.ts";
import { prepareReview } from "./review.ts";

export type ApprovalPresentationArgs = [...Required<Parameters<ApprovalInteraction>>, sudoToolCallId?: string];
export type ApprovalPresenter = Presenter<(
	ui: ExtensionUIContext, ...args: ApprovalPresentationArgs
) => Promise<ApprovalAnswer>>;

export async function showGatePrompt(pi: Pick<ExtensionAPI, "events" | "appendUsage">, ctx: GateContext, present: ApprovalPresenter | undefined,
	prompt: GatePrompt, historyId: string, signal: AbortSignal | undefined, sudoToolCallId?: string): Promise<ApprovalAnswer> {
	const { request, decision, options, id, label } = prompt;
	const opts = { ...(signal && { signal }), ...(prompt.timeout !== undefined && { timeout: prompt.timeout }) };
	let answer: ApprovalAnswer | undefined;
	pi.events.emit(APPROVAL_STATUS_CHANNEL, { type: "requested", toolCallId: id, toolName: request.tool } satisfies ApprovalStatusEvent);
	try {
		if (present && canPresent(ctx, present)) {
			const review = prepareReview(ctx, prompt.review, historyId, request, decision, message => recordModelUsage(pi, "approval_review", message));
			const displayed = label ? { ...request, cwd: `${label}:${request.cwd}` } : request;
			answer = await present.show(ctx.ui, displayed, decision, options, { ...opts, review }, sudoToolCallId);
		} else {
			const choice = await ctx.ui.select((label ? `${label}:${request.cwd}\n` : "") + formatApprovalPrompt(request, decision), [...options], { ...opts, blockedKind: "permission" });
			answer = await finishApprovalChoice(choice, ctx.ui, opts);
		}
		return answer;
	} finally {
		pi.events.emit(APPROVAL_STATUS_CHANNEL, { type: "resolved", toolCallId: id,
			outcome: answer?.kind === "approved" || answer?.kind === "remember" ? "approved" : "denied" } satisfies ApprovalStatusEvent);
	}
}
