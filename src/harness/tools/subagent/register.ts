import type { SubagentPort } from "../../session/contracts.ts";
import { Type } from "typebox";
import { showGatePrompt, type ApprovalPresenter } from "../approval/review/dialog.ts";
import { getCodexSpeed } from "../../models/codex-speed/state.ts";
import type { AgentWorkspace, AgentWorkspaceContext } from "./workspace.ts";
import type { ObserveSubagent, SubagentDetails } from "./types.ts";
import { queryAgentsSummary } from "./commands.ts";
import { recordModelUsage } from "../../observability/stats/background-usage.ts";
import { SubagentSession } from "./lifecycle.ts";
import { createRunId, executeSubagent } from "./executor.ts";
import { subagentTelemetry } from "./telemetry.ts";
import type { GateContext } from "../../session/tools/context.ts";
import type { RegisterWorkspaceTool } from "../register.ts";

const subagentParams = Type.Object(
	{
		task: Type.String({
			minLength: 1,
			description: "Self-contained task including essential context from this conversation.",
		}),
		profile: Type.Optional(Type.String({ minLength: 1, description: "Omit for fresh session alone. Name a profile for its role." })),
		cwd: Type.Optional(Type.String({ description: "Workspace-relative directory; default workspace." })),
	},
	{ additionalProperties: false },
);

export function bindSubagent(registerTool: RegisterWorkspaceTool, pi: SubagentPort, workspace: (ctx: AgentWorkspaceContext) => AgentWorkspace, observeRun: ObserveSubagent, approvalPresenter: ApprovalPresenter) {
	const session = new SubagentSession();
	registerTool<typeof subagentParams, SubagentDetails>({
		tool: {
			name: "subagent",
			exposure: "model-only",
			label: "subagent",
			description: "Delegate one task to a subagent in a fresh session.",
			parameters: subagentParams,
			execute(toolCallId, task, signal, onProgress, ctx) {
				const runId = createRunId();
				return executeSubagent(task, {
					session, workspace: workspace(ctx), currentModel: ctx.model, currentThinkingLevel: ctx.thinkingLevel,
					codexSpeed: task.profile === undefined ? getCodexSpeed(ctx.model?.provider, ctx.sessionManager.getBranch()) : null,
					availableTools: new Set(task.profile === undefined ? pi.loadout.getActiveToolNames() : pi.loadout.getAllTools().map(tool => tool.name)),
					signal, observeRun, ...(onProgress && { onProgress }),
					onUsage: (message, agent) => {
						if (!session.closed) recordModelUsage(pi, "subagent", message, agent);
					},
					askApproval: (prompt, signal) => showGatePrompt(pi, ctx, approvalPresenter, { ...prompt, id: `${runId}:${prompt.id}` }, toolCallId, signal),
				}, runId);
			},
		},
		repair: { shape: "task" },
		telemetry: subagentTelemetry,
	});
	return { close() { session.close(); }, command: {
		name: "agents",
		description: "List available subagents",
		handler: async (_args: string, ctx: Pick<GateContext, "model"> & { ui: Pick<GateContext["ui"], "notify"> }) => {
			ctx.ui.notify(await queryAgentsSummary(pi.loadout, ctx.model), "info");
		},
	} };
}
