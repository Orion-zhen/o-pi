import type { ExtensionContext, ExtensionUIContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ApprovalAnswer, ApprovalInteraction } from "../approval/runtime/interaction.ts";
import { canPresent, type Presenter } from "../presentation/presenter.ts";

import { loadApprovalGateConfig } from "../approval/config.ts";
import { remoteApprovalPaths } from "../approval/request/path.ts";
import { APPROVAL_STATUS_CHANNEL, type ApprovalStatusEvent } from "../approval/events.ts";
import { createApprovalGate, type ApprovalOutcome } from "../approval/index.ts";
import { buildFileApprovalRequest, buildWebFetchApprovalRequest, isApprovalToolCall } from "../approval/pi/request.ts";
import { buildPowerShellApprovalRequest } from "../approval/request/powershell.ts";
import { buildBashApprovalRequest } from "../approval/request/bash/parse.ts";
import type { ShellName } from "../shell-runtime/platform.ts";
import type { ShellCalls, ShellParams } from "../shell-runtime/prepare.ts";
import { evaluateShellGatePolicy } from "../approval/rules/policy.ts";
import { approvalText, formatShellPolicyEvaluation, formatApprovalPrompt, finishApprovalChoice } from "../approval/presentation.ts";
import type { SessionApprovalStore } from "../approval/rules/store.ts";
import type { ApprovalRequest } from "../approval/types.ts";
import { preflightWebFetch } from "../web-tools/fetch/approval-preflight.ts";
import { prepareReview } from "../approval/pi/review.ts";
import { DENIED_ENTRY } from "../approval/pi/review-context.ts";
import { isFailed } from "../file-tools/shared/result.ts";
import type { Askpass } from "../shell-runtime/askpass.ts";
import type { SshFileRoutes } from "../ssh/file-routes.ts";
import type { SshWorkspace } from "../ssh/workspace.ts";

export interface ApprovalWorkspace {
	shell: ShellCalls;
	ssh?: { workspace: SshWorkspace; files: SshFileRoutes; label: string };
}

type PreparedApproval = { request: ApprovalRequest; sudoToolCallId?: string | undefined; onApproved?: ((askpass?: Askpass) => void) | undefined } | { error: string };

export type ApprovalPresentationArgs = [...Parameters<ApprovalInteraction>, sudoToolCallId?: string];
export type ApprovalPresenter = Presenter<(
	ui: ExtensionUIContext, ...args: ApprovalPresentationArgs
) => Promise<ApprovalAnswer>>;

export default function approvalGateExtension(pi: ExtensionAPI, { shell: calls, ssh }: ApprovalWorkspace, present?: ApprovalPresenter, store?: SessionApprovalStore): void {
	const gate = createApprovalGate(store);
	const remote = ssh && { ...ssh, paths: remoteApprovalPaths(ssh.workspace) };

	async function inspectShellCall(shell: ShellName, input: ShellParams, ctx: ExtensionContext, sudoToolCallId?: string) {
		const call = await calls.prepare(shell, input, ctx);
		if (call.kind === "error") return { error: call.message };
		const request = shell === "powershell"
			? await buildPowerShellApprovalRequest(input.command, call, ctx.signal, remote?.paths)
			: await buildBashApprovalRequest(input.command, call, {
				askpass: calls.supportsAskpass && sudoToolCallId !== undefined, signal: ctx.signal, runtime: remote?.paths,
			});
		const command = request.askpassCommand;
		return { request, sudoToolCallId: command === undefined ? undefined : sudoToolCallId,
			onApproved: (askpass?: Askpass) => calls.save(input, command && askpass ? { ...call, command, askpass } : call) };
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
				loadApprovalGateConfig(ssh?.workspace, ctx.signal),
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
		let site = event.toolName === "webfetch" ? undefined : remote;
		let mount: { key: string; approve(): void } | undefined;
		if (remote && (event.toolName === "write" || event.toolName === "edit")) {
			const { input } = event;
			const route = remote.files.resolve(ctx, input.path);
			if (isFailed(route)) return { block: true, reason: route.error.message };
			if (route.host === remote.files.localSkills) site = undefined;
			if (route.mount) {
				const { key } = route.mount;
				mount = { key, approve: () => remote.files.approve(input, key) };
			}
		}
		const config = await loadApprovalGateConfig(site?.workspace, ctx.signal);
		if (!config.enabled) return;

		const presenter = ctx.hasUI && canPresent(ctx, present) ? present : undefined;
		let prepared: PreparedApproval;
		switch (event.toolName) {
			case "bash": case "powershell":
				prepared = await inspectShellCall(event.toolName, event.input, ctx, presenter && event.toolCallId);
				break;
			case "webfetch": {
				const web = await preflightWebFetch(event.input);
				if (!("target" in web)) return { block: true, reason: web.error };
				prepared = { request: buildWebFetchApprovalRequest(ctx.cwd, web.target), onApproved: web.grantPrivateAccess };
				break;
			}
			case "write": case "edit":
				prepared = { request: buildFileApprovalRequest(event, site?.workspace.root ?? ctx.cwd, site?.paths, mount?.key), onApproved: mount?.approve };
		}
		if ("error" in prepared) return { block: true, reason: prepared.error };

		const label = site?.label;
		let requested = false;
		let outcome: ApprovalOutcome | undefined;
		try {
			outcome = await gate.authorize(
				prepared.request,
				config,
				ctx.hasUI ? async (request, decision, options, opts) => {
					requested = true;
					pi.events.emit(APPROVAL_STATUS_CHANNEL, {
						type: "requested", toolCallId: event.toolCallId, toolName: event.toolName,
					} satisfies ApprovalStatusEvent);
					if (presenter) {
						const review = prepareReview(ctx, config.ai_review, event.parentToolCallId ?? event.toolCallId, request, decision);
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
