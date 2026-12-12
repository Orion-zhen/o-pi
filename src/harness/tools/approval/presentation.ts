import type { ApprovalVariable } from "./review/dialog-types.ts";
import type { ShellFactEvaluation } from "./rules/shell-facts.ts";
import { stripTerminalSequences } from "../../platform/text/terminal.ts";
import type { ApprovalDecision, ApprovalUnit, ShellApprovalRequest, SingleTargetRequest } from "./types.ts";

type AskDecision = Extract<ApprovalDecision, { kind: "ask" }>;

export function targetApprovalDetails(request: SingleTargetRequest) {
	const cwd = approvalText(request.cwd);
	if (request.tool === "webfetch") return { tool: request.tool, cwd, detail: request.detail };
	const path = approvalText(request.detail.path);
	if (request.tool === "write") return { tool: request.tool, cwd, detail: { path, content: approvalText(request.detail.content) } };
	return { tool: request.tool, cwd, detail: { path, edits: request.detail.edits.map(edit => ({ ...edit, old: approvalText(edit.old), new: approvalText(edit.new) })) } };
}

export function approvalItemReason({ unit, reason }: AskDecision["items"][number]): string {
	return approvalText("analysisNote" in unit && unit.analysisNote ? `${reason} ${unit.analysisNote}` : reason);
}

const sensitiveName = /TOKEN|SECRET|PASS(?:WORD|WD)?|CREDENTIAL|AUTH|(?:API|PRIVATE|ACCESS)_?KEY/iu;

function sensitiveValues(environment: ShellApprovalRequest["detail"]["environment"]): string[] {
	return Object.entries(environment ?? {}).flatMap(([name, value]) => sensitiveName.test(name) && value ? [value] : []);
}

export function hasSensitiveEnvironment(request: ShellApprovalRequest): boolean {
	return sensitiveValues(request.detail.environment).length > 0;
}

export function approvalTarget(request: ShellApprovalRequest, unit: ApprovalUnit, reveal = false): string {
	// 嵌套脚本可能来自启动变量，隐藏时只展示原始输入。
	if (!reveal && hasSensitiveEnvironment(request)) return approvalText("source" in unit ? unit.source : request.detail.command);
	return approvalText(unit.target.kind === "path-suffix" ? `<unknown-dir>/${unit.target.value}` : unit.target.value);
}

export function approvalEnvironment(environment: ShellApprovalRequest["detail"]["environment"], reveal: boolean): ApprovalVariable[] {
	const secrets = reveal ? [] : sensitiveValues(environment);
	return Object.entries(environment ?? {}).map(([name, value]) => {
		if (value === null) return { name, kind: "unset" };
		if (secrets.some((secret) => value.includes(secret))) return { name, kind: "hidden" };
		return { name, kind: "value", value: approvalText(value) };
	});
}

export function approvalText(text: string): string {
	return stripTerminalSequences(text)
		.replace(/\r\n?/gu, "\n")
		.replace(/\t/gu, "    ")
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "?");
}

export function formatShellPolicyEvaluation(request: ShellApprovalRequest, evaluation: ShellFactEvaluation, decision: ApprovalDecision): string {
	return [
		`Decision: ${decision.kind}`,
		"",
		"Facts:",
		...(evaluation.facts.length === 0 ? ["- none"] : evaluation.facts.map((fact) => `- ${fact}`)),
		"",
		"Matches:",
		...(evaluation.matches.length === 0
			? ["- none"]
			: evaluation.matches.map((match) => `- ${match.fact} <- ${match.classifier}: ${approvalTarget(request, match.unit)}`)),
		...(evaluation.unresolved.length ? ["", "Possible matches:", ...evaluation.unresolved.map(({ rule, unit }) => `- ${rule}: ${approvalTarget(request, unit)}`)] : []),
		...(evaluation.combinations.length === 0
			? []
			: ["", "Combinations:", ...evaluation.combinations.map(({ name }) => `- ${name}`)]),
	].join("\n");
}
