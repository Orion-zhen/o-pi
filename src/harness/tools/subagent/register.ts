import type { SubagentPort } from "../../session/contracts.ts";
import { Type } from "typebox";
import { showGatePrompt, type ApprovalPresenter } from "../approval/review/dialog.ts";
import { getCodexSpeed } from "../../models/codex-speed/state.ts";
import type { AgentWorkspace, AgentWorkspaceContext } from "./workspace.ts";
import type { ObserveSubagent, SubagentDetails, SubagentRun } from "./types.ts";
import { queryAgentsSummary } from "./commands.ts";
import { loadSubagentConfig } from "./config.ts";
import { formatModelReference } from "./profiles/model.ts";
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

async function delegate(pi: SubagentPort, ctx: GateContext, id: string, named: boolean) {
	const previous = pi.resumeRun(id);
	if (previous) return { run: previous, config: await loadSubagentConfig() };
	const parent = formatModelReference(ctx.model);
	const thinking = ctx.thinkingLevel;
	const codexSpeed = named ? null : getCodexSpeed(ctx.model?.provider, ctx.sessionManager.getBranch());
	const tools = named ? pi.loadout.getAllTools().map(tool => tool.name) : pi.loadout.getActiveToolNames().filter(name => name !== "subagent");
	const config = await loadSubagentConfig();
	const model = config.defaultModel ?? parent;
	const run: SubagentRun = { kind: "queued", runId: createRunId(), selection: {
		...(model && { model }), thinkingLevel: config.defaultThinkingLevel ?? thinking, codexSpeed, tools, warnings: [],
	} };
	return { run, config };
}

export function bindSubagent(registerTool: RegisterWorkspaceTool, pi: SubagentPort, workspace: (ctx: AgentWorkspaceContext) => AgentWorkspace, observeRun: ObserveSubagent, approvalPresenter: ApprovalPresenter) {
	const session = new SubagentSession();
	registerTool<typeof subagentParams, SubagentDetails>({
		tool: {
			name: "subagent",
			exposure: "model-only",
			label: "subagent",
			description: "Delegate one task to a subagent in a fresh session.",
			parameters: subagentParams,
			async execute(toolCallId, task, signal, onProgress, ctx) {
				const { run, config } = await delegate(pi, ctx, toolCallId, task.profile !== undefined);
				return executeSubagent(task, {
					session, config, workspace: workspace(ctx), signal, pause: pi.pause, observeRun, ...(onProgress && { onProgress }),
					defer: paused => pi.deferRun(toolCallId, paused),
					onUsage: (message, agent) => {
						if (!session.closed) recordModelUsage(pi, "subagent", message, agent);
					},
					askApproval: (prompt, signal) => showGatePrompt(pi, ctx, approvalPresenter, { ...prompt, id: `${run.runId}:${prompt.id}` }, toolCallId, signal),
				}, run);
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
