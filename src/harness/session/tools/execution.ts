import { bindSubagent } from "../../tools/subagent/register.ts";
import type { SessionConfig } from "../options.ts";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { SessionStartEvent, ToolCallEvent, ToolResultEvent } from "../events.ts";
import { createApprovalGate } from "../../tools/approval/session.ts";
import { createFileTools } from "../../tools/files/register.ts";
import { workspaceRegistrar } from "../../tools/register.ts";
import { bindShellTools } from "../../tools/shell/register.ts";
import { captureUserBash } from "../../tools/shell/user-bash.ts";
import { bindSkillTool } from "../../tools/skill.ts";
import { createWebTools } from "../../tools/web/register.ts";
import { lspCommand } from "../../workspace/lsp/commands.ts";
import { skillStatusCommand } from "../../context/skills/commands.ts";
import type { NestedToolExecutionEvent } from "../../tools/nested-calls.ts";
import type { BoundTool } from "./catalog.ts";
import type { GateContext } from "./context.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export interface WorkspaceCommand {
	name: string;
	description: string;
	handler(args: string, ctx: GateContext): Promise<void>;
	getArgumentCompletions?(prefix: string): { value: string; label: string; description?: string }[];
}

export function bindWorkspaceExecution(session: WorkspaceSession, { workspace, host, telemetry }: SessionConfig) {
	const { cwd, sessionManager, modelRuntime, settingsManager } = session;
	const target = workspace.openTools();
	const child = host.kind === "subagent";
	function context(signal = session.agent.signal): GateContext {
		return { cwd, sessionManager, signal, model: session.model, thinkingLevel: session.thinkingLevel, modelRegistry: modelRuntime,
			ui: host.ui, isProjectTrusted: () => settingsManager.isProjectTrusted() };
	}
	const catalog = new Map<string, BoundTool>();
	const register = workspaceRegistrar(definition => {
		catalog.set(definition.name, {
			...definition, exposure: definition.exposure ?? "direct",
			execute: (id, args, signal, update) => definition.execute(id, args, signal, update, context(signal)),
		});
	}, telemetry);
	const appendEntry = (type: string, data: unknown) => session.appendEntry(type, data);
	const port = { onApproval: event => session.bindings.approval(event), appendEntry, appendUsage: ({ kind, provider, model, usage, note }) => {
		const entry = sessionManager.appendUsage(kind, provider, model, usage, note);
		session.emit({ type: "entry_appended", entry });
	} } satisfies Parameters<typeof createApprovalGate>[0];
	const gate = createApprovalGate(port, target, host);
	bindShellTools(register, target.shell);
	const files = createFileTools(register, appendEntry, target.files);
	const keepObservations = (reason: SessionStartEvent["reason"] | "quit") => reason === "reload" || session.canResume;
	bindSkillTool(register, appendEntry, () => session.skills);
	const closeWeb = createWebTools(register);
	const subagent = child ? undefined : bindSubagent(register, {
		...port, loadout: session.loadout, get pause() { return session.suspension.signal; },
		resumeRun: id => session.activeBatch.resumeRun(id),
		deferRun: (id, run) => session.activeBatch.defer(id, run),
	}, workspace.agentWorkspace, host.observeSubagent, host.approval);
	const commands: WorkspaceCommand[] = [lspCommand(target.lsp, target.site.cwd), gate.command, skillStatusCommand, ...(subagent ? [subagent.command] : [])];
	return {
		catalog, commands, context, assignedTools: child ? host.tools : undefined,
		captureGroup: files.captureGroup,
		runUserBash(command: string, signal: AbortSignal, onChunk: (text: string) => void) {
			return captureUserBash(onData => target.shell.runUserBash(command, context(signal), onData), signal, onChunk);
		},
		async start(event: SessionStartEvent) {
			telemetry.onSessionStart(event, { cwd: target.site.cwd({ cwd }), sessionId: sessionManager.getSessionId(), notify: message => { if (settingsManager.notices.telemetry) host.ui.notify(message, "warning"); } });
			if (keepObservations(event.reason)) await files.restore(context());
		},
		async beforeCall(event: ToolCallEvent, signal?: AbortSignal) {
			const ctx = context(signal);
			const pause = event.parentToolCallId === undefined ? session.suspension.signal : undefined;
			const blocked = await gate.beforeCall(event, ctx, pause);
			if (blocked) return blocked;
			ctx.signal?.throwIfAborted();
			// 脚本超时后仍要结算已执行的 Shell 写入，观察窗口只随整轮取消。
			await files.beforeCall(event, context());
		},
		async afterCall(event: ToolResultEvent) {
			await files.afterCall(event);
			telemetry.onToolResult(event);
		},
		async observe(event: AgentEvent | NestedToolExecutionEvent, turnIndex = 0) {
			switch (event.type) {
				case "turn_start": {
					const model = session.model;
					telemetry.onTurnStart({ type: "turn_start", turnIndex, timestamp: Date.now() }, {
						thinking: session.thinkingLevel, ...(model && { model: { provider: model.provider, id: model.id } }),
					});
					break;
				}
				case "message_end": telemetry.onMessageEnd(event); break;
				case "tool_execution_start": telemetry.onToolExecutionStart(event); break;
				case "tool_execution_end": await files.toolEnd(event); telemetry.onToolExecutionEnd(event); break;
			}
		},
		async close(reason: "reload" | "quit") {
			try { await files.close(context(), keepObservations(reason)); }
			finally { await Promise.all([subagent?.close(), closeWeb(), telemetry.onSessionShutdown(), workspace.closeTools(reason)]); }
		},
	};
}
