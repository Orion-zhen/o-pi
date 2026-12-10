import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { showGatePrompt, type ApprovalPresenter } from "../approval/pi/dialog.ts";
import { CODEX_SPEED_ENTRY, getCodexSpeed, supportsCodexSpeed } from "../codex-speed/state.ts";
import type { HarnessWorkspace } from "./session.ts";
import type { ObserveSubagent, SubagentDetails } from "../subagent/types.ts";
import { queryAgentsSummary } from "../subagent/commands.ts";
import { subagentChildMode } from "../subagent/constants.ts";
import { nestedMutation, NESTED_MUTATION_ENTRY } from "../storage/nested-mutation.ts";
import { recordModelUsage } from "../stats/background-usage.ts";
import { SubagentSession } from "../subagent/execution-lifecycle.ts";
import { createRunId, executeSubagent } from "../subagent/executor.ts";
import { subagentTelemetry } from "../subagent/telemetry.ts";
import { createToolRegistrar, type ToolTelemetrySink } from "./register-tool.ts";

const subagentParams = Type.Object(
	{
		task: Type.String({
			minLength: 1,
			description: "Include the goal and any needed facts, decisions, or constraints.",
		}),
		profile: Type.Optional(Type.String({ minLength: 1, description: "Omit for fresh context alone. Name a profile for its role." })),
		cwd: Type.Optional(Type.String({ description: "Workspace-relative directory; default workspace." })),
	},
	{ additionalProperties: false },
);

export function createSubagentExtension(
	{ agentWorkspace: workspace }: Pick<HarnessWorkspace, "agentWorkspace">,
	observeRun?: ObserveSubagent,
	approvalPresenter?: ApprovalPresenter,
): (pi: ExtensionAPI, telemetry?: ToolTelemetrySink) => void {
	return function subagentExtension(pi, telemetry): void {
		if (subagentChildMode()) {
			const speed = process.env.OPI_SUBAGENT_CODEX_SPEED;
			if (speed) pi.on("session_start", (_event, ctx) => {
				if (supportsCodexSpeed(ctx.model?.provider)) pi.appendEntry(CODEX_SPEED_ENTRY, speed);
			});
			pi.on("tool_execution_end", event => {
				if (event.parentToolCallId === undefined || event.isError) return;
				const mutation = nestedMutation(event.toolCallId, event.toolName, event.result);
				if (mutation) pi.appendEntry(NESTED_MUTATION_ENTRY, mutation);
			});
			return;
		}
		const registerTool = createToolRegistrar(pi, telemetry);
		let session = new SubagentSession();
		pi.on("session_shutdown", () => {
			session.close();
			session = new SubagentSession();
		});

		registerTool<typeof subagentParams, SubagentDetails>({
			tool: {
				name: "subagent",
				exposure: "model-only",
				defaultActive: false,
				label: "subagent",
				description: "Delegate one task to a subagent with clean context.",
				promptSnippet: "delegate a bounded task",
				parameters: subagentParams,
				execute(toolCallId, task, signal, onProgress, ctx) {
					const owner = session;
					const runId = createRunId();
					return executeSubagent(task, {
						session, workspace: workspace(ctx), currentModel: ctx.model, currentThinkingLevel: pi.getThinkingLevel(),
						codexSpeed: task.profile === undefined ? getCodexSpeed(ctx.model?.provider, ctx.sessionManager.getBranch()) : null,
						availableTools: new Set(task.profile === undefined ? pi.getActiveTools() : pi.getAllTools().map(tool => tool.name)),
						signal, ...(onProgress && { onProgress }), ...(observeRun && { observeRun }),
						onUsage: (message, agent) => {
							if (session === owner) recordModelUsage(pi, "subagent", message, agent);
						},
						...(ctx.hasUI && {
							askApproval: (prompt, signal) => showGatePrompt(pi, ctx, approvalPresenter, { ...prompt, id: `${runId}:${prompt.id}` }, toolCallId, signal),
						}),
					}, runId);
				},
			},
			repair: { shape: "task" },
			telemetry: subagentTelemetry,
		});
		pi.registerCommand("agents", {
			description: "List available subagents",
			handler: async (_args, ctx) => {
				ctx.ui.notify(await queryAgentsSummary(pi, ctx.model), "info");
			},
		});
	};
}
