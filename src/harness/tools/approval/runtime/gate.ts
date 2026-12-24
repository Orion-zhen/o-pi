import { ALLOW_ONCE, APPROVAL_OPTIONS, DENY, DENY_WITH_INSTRUCTION, type ApprovalOptions } from "../review/dialog-types.ts";
import { evaluateGatePolicy } from "../rules/policy.ts";
import type { SessionApprovalStore } from "../rules/store.ts";
import type { ApprovalGateConfig, ApprovalRequest, AskDecision } from "../types.ts";
import type { ApprovalAnswer, ApprovalOutcome } from "./interaction.ts";

const USER_DENIED_REASON = "User denied this tool call.";

export async function authorize(
	request: ApprovalRequest, config: ApprovalGateConfig, store: SessionApprovalStore,
	ask: (decision: AskDecision, options: ApprovalOptions) => Promise<ApprovalAnswer>,
): Promise<ApprovalOutcome> {
	const decision = evaluateGatePolicy(request, config, store);
	if (decision.kind === "allow") return { kind: "approved" };
	if (decision.kind === "deny") {
		const source = decision.rule_name === undefined ? "Approval Gate" : `Approval Gate rule "${decision.rule_name}"`;
		return { kind: "blocked", reason: `Blocked by ${source}: ${decision.reason}` };
	}
	const remember = store.prepareGrant(request, decision.items.map(({ unit }) => unit));
	const answer = await ask(decision, remember ? APPROVAL_OPTIONS : [ALLOW_ONCE, DENY, DENY_WITH_INSTRUCTION]);
	switch (answer.kind) {
		case "approved": return answer;
		case "ai-denied": return { kind: "blocked", reason: `Blocked by Approval Gate (AI review): ${answer.reason}` };
		case "denied": {
			const instruction = answer.instruction?.trim();
			return { kind: "blocked", reason: instruction ? `${USER_DENIED_REASON}\n\nInstruction from user:\n${instruction}` : USER_DENIED_REASON };
		}
		case "remember":
			if (!remember) return { kind: "blocked", reason: USER_DENIED_REASON };
			remember();
			return { kind: "approved" };
	}
}
