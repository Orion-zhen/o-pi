import type { SubagentPort } from "../runtime/session/contracts.ts";
import { Type } from "typebox";
import { showGatePrompt, type ApprovalPresenter } from "../approval/pi/dialog.ts";
import { getCodexSpeed } from "../codex-speed/state.ts";
import type { HarnessWorkspace } from "./session.ts";
import type { ObserveSubagent, SubagentDetails } from "../subagent/types.ts";
import { queryAgentsSummary } from "../subagent/commands.ts";
import { recordModelUsage } from "../stats/background-usage.ts";
import { SubagentSession } from "../subagent/execution-lifecycle.ts";
import { createRunId, executeSubagent } from "../subagent/executor.ts";
import { subagentTelemetry } from "../subagent/telemetry.ts";
import type { GateContext } from "../runtime/session/tool-context.ts";
import { workspaceRegistrar, type AddWorkspaceTool, type ToolTelemetrySink } from "./register-tool.ts";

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

export function bindSubagent(add: AddWorkspaceTool, pi: SubagentPort, workspace: HarnessWorkspace["agentWorkspace"], telemetry?: ToolTelemetrySink, observeRun?: ObserveSubagent, approvalPresenter?: ApprovalPresenter) {
	const registerTool = workspaceRegistrar(add, telemetry);
	let session = new SubagentSession();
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
					...(ctx.hasUI && approvalPresenter && {
						askApproval: (prompt, signal) => showGatePrompt(pi, ctx, approvalPresenter, { ...prompt, id: `${runId}:${prompt.id}` }, toolCallId, signal),
					}),
				}, runId);
			},
		},
		repair: { shape: "task" },
		telemetry: subagentTelemetry,
	});
	return { close() { session.close(); session = new SubagentSession(); }, command: {
		name: "agents",
		description: "List available subagents",
		handler: async (_args: string, ctx: Pick<GateContext, "model"> & { ui: Pick<GateContext["ui"], "notify"> }) => {
			ctx.ui.notify(await queryAgentsSummary(pi, ctx.model), "info");
		},
	} };
}
