import type { ExtensionContext, ExtensionUIContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ApprovalAnswer, ApprovalInteraction, ApprovalOutcome } from "../approval/runtime/interaction.ts";
import { canPresent, type Presenter } from "../presentation/presenter.ts";

import { loadApprovalGateConfig } from "../approval/config.ts";
import { hostSite, type WorkspaceSite } from "../workspace/site.ts";
import { workspaceApprovalPaths } from "../approval/request/path.ts";
import { APPROVAL_STATUS_CHANNEL, type ApprovalStatusEvent } from "../approval/events.ts";
import { authorize } from "../approval/runtime/gate.ts";
import { buildFileApprovalRequest, buildWebFetchApprovalRequest, isApprovalToolCall } from "../approval/pi/request.ts";
import { buildPowerShellApprovalRequest } from "../approval/request/powershell.ts";
import { buildBashApprovalRequest } from "../approval/request/bash/parse.ts";
import type { ShellName } from "../shell-tools/runtime/platform.ts";
import type { ShellCalls, ShellParams } from "../shell-tools/prepare.ts";
import { evaluateShellGatePolicy } from "../approval/rules/policy.ts";
import { approvalText, formatShellPolicyEvaluation, formatApprovalPrompt, finishApprovalChoice } from "../approval/presentation.ts";
import { SessionApprovalStore } from "../approval/rules/store.ts";
import type { ApprovalRequest } from "../approval/types.ts";
import { preflightWebFetch } from "../web-tools/fetch/approval-preflight.ts";
import { recordModelUsage } from "../stats/background-usage.ts";
import { prepareReview } from "../approval/pi/review.ts";
import { DENIED_ENTRY } from "../approval/pi/review-context.ts";
import { isFailed } from "../file-tools/shared/result.ts";
import type { Askpass } from "../shell-tools/runtime/askpass.ts";
import type { FileWorkspace } from "../file-tools/pi/workspace.ts";

export interface ApprovalWorkspace {
	shell: ShellCalls;
	site: WorkspaceSite;
	files: Pick<FileWorkspace, "inspect">;
}

type PreparedApproval = { request: ApprovalRequest; sudoToolCallId?: string; onApproved?: ((askpass?: Askpass) => void) | undefined } | { error: string };

export type ApprovalPresentationArgs = [...Required<Parameters<ApprovalInteraction>>, sudoToolCallId?: string];
export type ApprovalPresenter = Presenter<(
	ui: ExtensionUIContext, ...args: ApprovalPresentationArgs
) => Promise<ApprovalAnswer>>;

export default function approvalGateExtension(pi: ExtensionAPI, { shell: calls, site: workspace, files }: ApprovalWorkspace, present?: ApprovalPresenter, store = new SessionApprovalStore()): void {
	const paths = workspaceApprovalPaths(workspace);

	async function inspectShellCall(shell: ShellName, input: ShellParams, ctx: ExtensionContext, sudoToolCallId?: string) {
		const call = await calls.prepare(shell, input, ctx);
		if (call.kind === "error") return { error: call.message };
		const onApproved = () => call.approve(call.run);
		if (shell === "powershell") return { request: await buildPowerShellApprovalRequest(input.command, call, paths, ctx.signal), onApproved };

		const inspectBash = (askpass: boolean) => buildBashApprovalRequest(input.command, call, { runtime: paths, askpass, signal: ctx.signal });
		const { withAskpass } = call;
		if (!withAskpass || sudoToolCallId === undefined) return { request: await inspectBash(false), onApproved };
		const request = await inspectBash(true);
		const command = request.askpassCommand;
		if (command === undefined) return { request, onApproved };
		return { request, sudoToolCallId, onApproved(ask?: Askpass) { call.approve(ask ? withAskpass(command, ask) : call.run); } };
	}

	pi.registerCommand("approval-check", {
		description: "Explain the shell gate decision without executing the command.",
		async handler(args, ctx) {
			const input = args.trim();
			const shell = /^--powershell(?:\s|$)/u.test(input) ? "powershell" : "bash";
			const command = shell === "powershell" ? input.slice("--powershell".length).trimStart() : input;
			if (command.length === 0) {
				ctx.ui.notify("Usage: /approval-check [--powershell] <command>", "warning");
				return;
			}
			const [config, inspection] = await Promise.all([
				loadApprovalGateConfig(workspace, ctx.signal),
				inspectShellCall(shell, { command }, ctx),
			]);
			if ("error" in inspection) return ctx.ui.notify(inspection.error, "warning");
			const evaluation = evaluateShellGatePolicy(inspection.request, config.tools.shell, { matchesAllowRule: () => false });
			const decision = config.enabled ? evaluation.decision : { kind: "allow" as const };
			ctx.ui.notify(
				approvalText(formatShellPolicyEvaluation(inspection.request, evaluation.facts, decision)),
				decision.kind === "deny" ? "warning" : "info",
			);
		},
	});
	pi.on("tool_call", async (event, ctx) => {
		if (!isApprovalToolCall(event)) return;
		const presenter = ctx.hasUI && canPresent(ctx, present) ? present : undefined;
		let site: WorkspaceSite;
		let prepare: () => PreparedApproval | Promise<PreparedApproval>;
		switch (event.toolName) {
			case "write": case "edit": {
				const file = files.inspect(ctx, event.input);
				if (isFailed(file)) return { block: true, reason: file.error.message };
				site = file.site;
				prepare = () => ({ request: buildFileApprovalRequest(event, file.cwd, workspaceApprovalPaths(file.site), file.key), onApproved: file.approve });
				break;
			}
			case "webfetch":
				site = hostSite;
				prepare = async () => {
					const web = await preflightWebFetch(event.input);
					return "target" in web ? { request: buildWebFetchApprovalRequest(ctx.cwd, web.target), onApproved: web.grantPrivateAccess } : { error: web.error };
				};
				break;
			case "bash": case "powershell":
				site = workspace;
				prepare = () => inspectShellCall(event.toolName, event.input, ctx, presenter && event.toolCallId);
		}
		const config = await loadApprovalGateConfig(site, ctx.signal);
		if (!config.enabled) return;
		const prepared = await prepare();
		if ("error" in prepared) return { block: true, reason: prepared.error };

		const label = site.label;
		let requested = false;
		let outcome: ApprovalOutcome | undefined;
		try {
			outcome = await authorize(
				prepared.request, config, store,
				ctx.hasUI ? async (request, decision, options, opts) => {
					requested = true;
					pi.events.emit(APPROVAL_STATUS_CHANNEL, {
						type: "requested", toolCallId: event.toolCallId, toolName: event.toolName,
					} satisfies ApprovalStatusEvent);
					if (presenter) {
						const review = prepareReview(ctx, config.ai_review, event.parentToolCallId ?? event.toolCallId, request, decision, message => recordModelUsage(pi, "approval_review", message));
						const displayed = label ? { ...request, cwd: `${label}:${request.cwd}` } : request;
						return presenter.show(ctx.ui, displayed, decision, options, { ...opts, ...(ctx.signal && { signal: ctx.signal }), review }, prepared.sudoToolCallId);
					}
					const choice = await ctx.ui.select((label ? `${label}:${request.cwd}\n` : "") + formatApprovalPrompt(request, decision), [...options], { ...opts, blockedKind: "permission" });
					return finishApprovalChoice(choice, ctx.ui, opts);
				} : undefined,
			);
			if (outcome.kind === "blocked") {
				if (config.ai_review.enabled && event.toolName !== "webfetch") pi.appendEntry(DENIED_ENTRY, event.toolCallId);
				return { block: true, reason: outcome.reason };
			}
			prepared.onApproved?.(outcome.askpass);
		} finally {
			if (requested) {
				pi.events.emit(APPROVAL_STATUS_CHANNEL, {
					type: "resolved",
					toolCallId: event.toolCallId,
					outcome: outcome?.kind === "approved" ? "approved" : "denied",
				} satisfies ApprovalStatusEvent);
			}
		}
	});
}
