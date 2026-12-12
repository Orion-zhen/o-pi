import { bindSubagent } from "../../tools/subagent/register.ts";
import type { SessionConfig } from "../options.ts";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { SessionStartEvent, ToolCallEvent, ToolResultEvent } from "../events.ts";
import { createApprovalGate } from "../../tools/approval/session.ts";
import { createFileTools } from "../../tools/files/register.ts";
import type { AddWorkspaceTool } from "../../tools/register.ts";
import { bindShellTools } from "../../tools/shell/register.ts";
import { bindSkillTool } from "../../tools/skill.ts";
import { createWebTools } from "../../tools/web/register.ts";
import { lspCommand } from "../../workspace/lsp/commands.ts";
import { skillStatusCommand } from "../../context/skills/commands.ts";
import type { NestedToolExecutionEvent } from "../../tools/nested-calls.ts";
import type { BoundTool } from "./catalog.ts";
import type { GateContext } from "./context.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

interface WorkspaceCommand {
	name: string;
	description: string;
	handler(args: string, ctx: GateContext): Promise<void>;
	getArgumentCompletions?(prefix: string): { value: string; label: string; description: string }[];
}

export function bindWorkspaceExecution(session: WorkspaceSession, { workspace, host, telemetry }: SessionConfig) {
	const { cwd, sessionManager, modelRuntime, settingsManager } = session;
	const target = workspace.openTools(cwd);
	const child = host.kind === "subagent";
	const modelRegistry = { getAll: () => [...modelRuntime.getModels()], streamSimple: modelRuntime.stream };
	function context(signal = session.agent.signal): GateContext {
		return { cwd, sessionManager, signal, model: session.model, thinkingLevel: session.thinkingLevel, modelRegistry,
			ui: host.ui, hasUI: !child && !!host.approval, isProjectTrusted: () => settingsManager.isProjectTrusted() };
	}
	const catalog = new Map<string, BoundTool>();
	const add: AddWorkspaceTool = definition => {
		const executor: BoundTool["executor"] = { ...definition,
			execute: (id, args, signal, update) => definition.execute(id, args, signal, update, context(signal)) };
		catalog.set(definition.name, { definition, executor });
	};
	const appendEntry = (type: string, data: unknown) => session.appendEntry(type, data);
	const port = { onApproval: event => session.bindings.approval(event), appendEntry, appendUsage: ({ kind, provider, model, usage, note }) => {
		const entry = sessionManager.appendUsage(kind, provider, model, usage, note);
		session.emit({ type: "entry_appended", entry });
	} } satisfies Parameters<typeof createApprovalGate>[0];
	const gate = createApprovalGate(port, target, host);
	bindShellTools(add, target.shell, telemetry);
	const files = createFileTools(add, appendEntry, target.files, telemetry);
	bindSkillTool(add, appendEntry, telemetry, () => session.skills);
	const closeWeb = createWebTools(add, telemetry);
	const subagent = child ? undefined : bindSubagent(add, { ...port, getAllTools: () => session.loadout.getAllTools(), getActiveTools: () => session.loadout.getActiveToolNames(), getThinkingLevel: () => session.thinkingLevel }, workspace.agentWorkspace, telemetry, host.observeSubagent, host.approval);
	const commands: WorkspaceCommand[] = [lspCommand(target.lsp, target.site.cwd), gate.command, skillStatusCommand, ...(subagent ? [subagent.command] : [])];
	return {
		catalog, commands, context, assignedTools: child ? host.tools : undefined, userBash: (path?: string) => workspace.userBash(target.shell, context(), path),
		async start(event: SessionStartEvent) {
			telemetry.onSessionStart(event, { cwd: target.site.cwd({ cwd }), sessionId: sessionManager.getSessionId(), notify: message => { if (settingsManager.notices.telemetry) host.ui.notify(message, "warning"); } });
			await files.start(event, context());
		},
		async beforeCall(event: ToolCallEvent, signal?: AbortSignal) {
			const ctx = context(signal);
			const blocked = await gate.beforeCall(event, ctx);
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
				case "message_end": telemetry.onMessageEnd(event); await files.messageEnd(event); break;
				case "tool_execution_start": telemetry.onToolExecutionStart(event); await files.toolStart(event); break;
				case "tool_execution_end": await files.toolEnd(event); telemetry.onToolExecutionEnd(event); break;
			}
		},
		async close(reason: "reload" | "quit") {
			try { await files.close({ type: "session_shutdown", reason }, context()); }
			finally { await Promise.all([subagent?.close(), closeWeb(), telemetry.onSessionShutdown(), workspace.closeTools?.(reason)]); }
		},
	};
}
