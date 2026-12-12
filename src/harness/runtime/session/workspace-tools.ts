import { bindSubagent } from "../../bindings/subagent.ts";
import type { ObserveSubagent } from "../../subagent/types.ts";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { SessionStartEvent } from "./types.ts";
import type { EventBus, ToolCallEvent, ToolResultEvent } from "./contracts.ts";
import type { SessionApprovalStore } from "../../approval/rules/store.ts";
import { createApprovalGate, type ApprovalPresenter } from "../../bindings/approval-gate.ts";
import { createFileTools } from "../../bindings/file-tools.ts";
import type { AddWorkspaceTool } from "../../bindings/register-tool.ts";
import type { HarnessWorkspace } from "../../bindings/session.ts";
import { bindShellTools } from "../../bindings/shell-tools.ts";
import { bindSkillTool } from "../../bindings/skill-context.ts";
import { createWebTools } from "../../bindings/web-tools.ts";
import { lspCommand } from "../../lsp/adapters/commands.ts";
import { indexedSkills } from "../../skill-context/loader.ts";
import { skillStatusCommand } from "../../skill-context/commands.ts";
import type { TelemetryService } from "../../telemetry/service.ts";
import type { NestedToolExecutionEvent } from "./nested-tool-calls.ts";
import type { BoundTool } from "./tool-catalog.ts";
import type { GateContext, SessionUI } from "./tool-context.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

export type WorkspaceToolPresentation = {
	ui: SessionUI;
	tools: string[];
	parentApproval: import("../../subagent/channel.ts").ParentApproval | undefined;
} | {
	ui: SessionUI;
	observeSubagent: ObserveSubagent;
	approval: ApprovalPresenter | undefined;
	store: SessionApprovalStore;
};
export interface WorkspaceToolBindings {
	startup: import("../args.ts").Args | undefined;
	workspace: HarnessWorkspace;
	presentation: WorkspaceToolPresentation;
	telemetry: TelemetryService;
	events: EventBus;
}

interface WorkspaceCommand {
	name: string;
	description: string;
	handler(args: string, ctx: GateContext): Promise<void>;
	getArgumentCompletions?(prefix: string): { value: string; label: string; description: string }[];
}

export function bindWorkspaceExecution(session: WorkspaceSession, { workspace, presentation, telemetry, events }: WorkspaceToolBindings) {
	const { cwd, sessionManager, modelRuntime, settingsManager } = session;
	const target = workspace.openTools(cwd);
	const child = "parentApproval" in presentation;
	const modelRegistry = { getAll: () => [...modelRuntime.getModels()], streamSimple: modelRuntime.stream };
	function context(signal = session.agent.signal): GateContext {
		return { cwd, sessionManager, signal, model: session.model, thinkingLevel: session.thinkingLevel, modelRegistry,
			ui: presentation.ui, mode: child || presentation.approval === undefined ? "print" : presentation.approval.mode, hasUI: !child && !!presentation.approval, isProjectTrusted: () => settingsManager.isProjectTrusted() };
	}
	const catalog = new Map<string, BoundTool>();
	const sourceInfo = { path: "<inline:tools-runtime>", source: "inline", scope: "temporary", origin: "top-level" } as const;
	const add: AddWorkspaceTool = definition => {
		const executor: BoundTool["executor"] = { ...definition,
			execute: (id, args, signal, update) => definition.execute(id, args, signal, update, context(signal)) };
		catalog.set(definition.name, { definition, executor, sourceInfo });
	};
	const appendEntry = (type: string, data: unknown) => session.appendEntry(type, data);
	const port = { events, appendEntry, appendUsage: ({ kind, provider, model, usage, note }) => {
		const entry = sessionManager.appendUsage(kind, provider, model, usage, note);
		session.emit({ type: "entry_appended", entry });
	} } satisfies Parameters<typeof createApprovalGate>[0];
	const gate = createApprovalGate(port, target, presentation);
	bindShellTools(add, target.shell, telemetry);
	const files = createFileTools(add, appendEntry, target.files, telemetry);
	bindSkillTool(add, appendEntry, telemetry, target.project, () => indexedSkills([...session.resources.skills.values()]));
	const closeWeb = createWebTools(add, telemetry);
	const subagent = child ? undefined : bindSubagent(add, { ...port, getAllTools: () => session.loadout.getAllTools(), getActiveTools: () => session.loadout.getActiveToolNames(), getThinkingLevel: () => session.thinkingLevel }, workspace.agentWorkspace, telemetry, presentation.observeSubagent, presentation.approval);
	const commands: WorkspaceCommand[] = [lspCommand(target.lsp, target.site.cwd), gate.command, skillStatusCommand, ...(subagent ? [subagent.command] : [])];
	return {
		catalog, commands, context, assignedTools: child ? presentation.tools : undefined, userBash: (path?: string) => workspace.userBash(target.shell, context(), path),
		async start(event: SessionStartEvent) {
			telemetry.onSessionStart(event, { cwd: target.site.cwd({ cwd }), sessionId: sessionManager.getSessionId(), notify: message => presentation.ui.notify(message, "warning") });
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
				case "turn_start": telemetry.onTurnStart({ type: "turn_start", turnIndex, timestamp: Date.now() }, { thinking: session.thinkingLevel, ...(session.model && { model: { provider: session.model.provider, id: session.model.id } }) }); break;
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
