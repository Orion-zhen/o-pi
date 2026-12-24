import type { ToolCallEvent } from "../../session/events.ts";
import type { ApprovalPort, EntryWriter } from "../../session/contracts.ts";
import type { GateContext } from "../../session/tools/context.ts";
import { showGatePrompt, type ApprovalPresenter } from "./review/dialog.ts";
import type { ParentApproval } from "../subagent/process/channel.ts";
import { loadApprovalGateConfig } from "./config.ts";
import { hostSite, type WorkspaceSite } from "../../workspace/site.ts";
import { workspaceApprovalPaths } from "./request/path.ts";
import { authorize } from "./runtime/gate.ts";
import { buildFileApprovalRequest, buildWebFetchApprovalRequest, isApprovalToolCall } from "./request/tools.ts";
import { buildPowerShellApprovalRequest } from "./request/powershell/parse.ts";
import { buildBashApprovalRequest } from "./request/bash/parse.ts";
import type { ShellName } from "../shell/runtime/platform.ts";
import type { ShellCalls, ShellParams } from "../shell/prepare.ts";
import { evaluateShellGatePolicy } from "./rules/policy.ts";
import { approvalText, formatShellPolicyEvaluation } from "./presentation.ts";
import { SessionApprovalStore } from "./rules/store.ts";
import type { ApprovalRequest } from "./types.ts";
import { preflightWebFetch } from "../web/fetch/approval-preflight.ts";
import { DENIED_ENTRY } from "./review/context.ts";
import { isFailed } from "../files/shared/result.ts";
import type { Askpass } from "../shell/runtime/askpass.ts";
import type { FileWorkspace } from "../files/workspace/bind.ts";

export interface ApprovalWorkspace {
	shell: ShellCalls;
	site: WorkspaceSite;
	files: Pick<FileWorkspace, "inspect">;
}

type PreparedApproval = { request: ApprovalRequest; sudoToolCallId?: string; onApproved?: ((askpass?: Askpass) => void) | undefined } | { error: string };

export type { ApprovalPresentation, ApprovalPresenter } from "./review/dialog.ts";

type GatePresentation = { kind: "interactive"; approval: ApprovalPresenter; store: SessionApprovalStore }
	| { kind: "subagent"; parentApproval: ParentApproval };

export function createApprovalGate(pi: ApprovalPort & EntryWriter,
	{ shell: calls, site: workspace, files }: ApprovalWorkspace, presentation: GatePresentation) {
	const child = presentation.kind === "subagent";
	const store = child ? new SessionApprovalStore() : presentation.store;
	const paths = workspaceApprovalPaths(workspace);

	async function inspectShellCall(shell: ShellName, input: ShellParams, ctx: GateContext, sudoToolCallId?: string) {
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

	const command = {
		name: "approval-check",
		description: "Explain the shell gate decision without executing the command.",
		async handler(args: string, ctx: GateContext) {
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
	};
	const beforeCall = async (event: ToolCallEvent, ctx: GateContext, pause?: AbortSignal) => {
		if (!isApprovalToolCall(event)) return;
		let site: WorkspaceSite;
		let prepare: () => PreparedApproval | Promise<PreparedApproval>;
		switch (event.toolName) {
			case "write": case "edit": {
				const file = files.inspect(ctx, event.input);
				if (isFailed(file)) return { block: true, reason: file.error.message };
				site = file.site;
				prepare = () => {
					const filePaths = file.site === workspace ? paths : workspaceApprovalPaths(file.site);
					return { request: buildFileApprovalRequest(event, file.cwd, filePaths, file.key), onApproved: file.approve };
				};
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
				prepare = () => inspectShellCall(event.toolName, event.input, ctx, child ? undefined : event.toolCallId);
		}
		const config = await loadApprovalGateConfig(site, ctx.signal);
		if (!config.enabled) return;
		const prepared = await prepare();
		if ("error" in prepared) return { block: true, reason: prepared.error };

		const { request } = prepared;
		const outcome = await authorize(request, config, store, async (decision, options) => {
			const signal = pause && ctx.signal ? AbortSignal.any([ctx.signal, pause]) : pause ?? ctx.signal;
			signal?.throwIfAborted();
			const prompt = { request, decision, options, id: event.toolCallId, review: config.ai_review,
				...(site.label && { label: site.label }), ...(config.ui.timeout_seconds > 0 && { timeout: config.ui.timeout_seconds * 1000 }) };
			try {
				return child ? await presentation.parentApproval(prompt, signal)
					: await showGatePrompt(pi, ctx, presentation.approval, prompt, event.parentToolCallId ?? event.toolCallId, signal, prepared.sudoToolCallId);
			} finally {
				// 暂停撤回审批时，界面可能返回拒绝，子进程通道则可能抛出请求中断错误。
				pause?.throwIfAborted();
			}
		});
		if (outcome.kind === "blocked") {
			if (config.ai_review.enabled && event.toolName !== "webfetch") pi.appendEntry(DENIED_ENTRY, event.toolCallId);
			return { block: true, reason: outcome.reason };
		}
		prepared.onApproved?.(outcome.askpass);
	};
	return { command, beforeCall };
}
