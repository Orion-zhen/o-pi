import { evaluateGatePolicy } from "../rules/policy.ts";
import type { SessionApprovalStore } from "../rules/store.ts";
import type { ApprovalGateConfig, ApprovalRequest } from "../types.ts";
import { handleAskDecision, type ApprovalOutcome, type ApprovalInteraction } from "./interaction.ts";

export async function authorize(
	request: ApprovalRequest, config: ApprovalGateConfig, store: SessionApprovalStore, interaction?: ApprovalInteraction,
): Promise<ApprovalOutcome> {
	const decision = evaluateGatePolicy(request, config, store);
	if (decision.kind === "allow") return { kind: "approved" };
	if (decision.kind === "deny") {
		const source = decision.rule_name === undefined ? "Approval Gate" : `Approval Gate rule "${decision.rule_name}"`;
		return { kind: "blocked", reason: `Blocked by ${source}: ${decision.reason}` };
	}
	if (interaction) return handleAskDecision(request, decision, config, store, interaction);
	return config.ui.non_interactive === "allow" ? { kind: "approved" }
		: { kind: "blocked", reason: `Approval required but no interactive UI is available: ${decision.reason}` };
}
