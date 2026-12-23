import type { GateContext } from "../../../session/tools/context.ts";
import type { AssistantMessage, Tool } from "@earendil-works/pi-ai";
import { compile, obj, oneOf, str } from "@earendil-works/pi-schema";
import { backgroundRequestOptions } from "../../../models/requests/stream.ts";
import { approvalText, hasSensitiveEnvironment } from "../presentation.ts";
import type { ReviewOpinion } from "./dialog-types.ts";
import type { ModelUsage } from "../../../observability/stats/background-usage.ts";
import type { ReviewPlan } from "./timing.ts";
import type { ApprovalDecision, ApprovalGateConfig, ApprovalRequest } from "../types.ts";
import { reviewContext, reviewPrompt } from "./context.ts";

const parameters = obj({ decision: { ...oneOf(["allow", "deny"]), type: "string" }, reason: str() });
const validator = compile(parameters);
const submit: Tool = {
	name: "submit_review", description: "Submit the one-time approval decision.",
	parameters,
	constrainedSampling: { type: "json_schema", strict: "prefer" },
};

function parseReview(response: AssistantMessage): ReviewOpinion {
	if (response.stopReason !== "toolUse" && response.stopReason !== "stop") {
		throw new Error(response.errorMessage || `审批请求未完成（${response.stopReason}）`);
	}
	const calls = response.content.filter(p => p.type === "toolCall");
	const call = calls[0];
	if (calls.length === 1 && call?.name === submit.name && validator.check(call.arguments)) {
		const reason = approvalText(call.arguments.reason);
		if (reason.trim()) return { decision: call.arguments.decision, reason };
	}
	throw new Error("审批模型必须调用一次 submit_review，并提供有效的决定和理由。");
}

export function prepareReview(ctx: GateContext, config: ApprovalGateConfig["ai_review"], id: string, request: ApprovalRequest,
	decision: Extract<ApprovalDecision, { kind: "ask" }>, recordUsage: (message: ModelUsage) => void): ReviewPlan | undefined {
	if (!config.enabled) return;
	if ("units" in request ? hasSensitiveEnvironment(request) : request.tool === "webfetch" && request.detail.redacted) return "unavailable";
	return {
		delay: config.auto_apply_seconds * 1000,
		async run(signal) {
			const model = ctx.modelRegistry.resolveModel(config.model, ctx.model);
			const content = reviewContext(ctx.sessionManager.getBranch(), id, config, request, decision);
			const result = await ctx.modelRegistry.stream(model, { systemPrompt: reviewPrompt, tools: [submit], messages: [{ role: "user", content, timestamp: Date.now() }] },
				backgroundRequestOptions(model, ctx.sessionManager.getSessionId(), config.thinking_level, signal)).result();
			signal.throwIfAborted();
			recordUsage(result);
			return parseReview(result);
		},
	};
}
