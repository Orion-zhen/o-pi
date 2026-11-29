import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { localAgentWorkspace, type AgentWorkspace } from "../subagent/workspace.ts";
import type { ExecutorContext, SubagentProgressCallback, SubagentToolParams, SubagentToolResult } from "../subagent/types.ts";
import {
	completeAgents,
	parsePipeline,
	queryAgentsSummary,
	querySubagentConfigSummary,
} from "../subagent/commands.ts";
import { SUBAGENT_COMMAND_ENTRY } from "../subagent/constants.ts";
import { SubagentExecutionRegistry } from "../subagent/execution-lifecycle.ts";
import { executeSubagent } from "../subagent/executor.ts";
import { subagentTelemetry } from "../subagent/telemetry.ts";
import { createToolRegistrar, type ToolTelemetrySink } from "../register-tool.ts";
import type { PromptWorkspace } from "../system-prompt/service.ts";
import { readCurrentSystemPrompt } from "../system-prompt/current.ts";

type SubagentCall = Pick<ExecutorContext, "toolCallId" | "getSystemPrompt"> & {
	signal: AbortSignal | undefined;
	onProgress: SubagentProgressCallback | undefined;
};

type AgentBinding = (ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">) => AgentWorkspace;

interface SubagentTuiModule {
	createSubagentCommandProgressAdapter(ui: ExtensionCommandContext["ui"]): {
		onProgress: SubagentProgressCallback;
		dispose(): void;
	};
}

export interface SubagentCommandPresentation {
	signal(): AbortSignal;
	onProgress: SubagentProgressCallback;
	present(result: SubagentToolResult): void;
}

const taskItem = Type.Object(
	{
		agent: Type.String({ minLength: 1 }),
		task: Type.String({
			minLength: 1,
			description: "Task; {previous} inserts the prior result and enforces sequence.",
		}),
		cwd: Type.Optional(Type.String({ description: "Workspace-relative directory; default workspace." })),
	},
	{ additionalProperties: false },
);

const subagentParams = Type.Object(
	{
		tasks: Type.Array(taskItem, { minItems: 1 }),
	},
	{ additionalProperties: false },
);

export interface SubagentExtensionOptions {
	loadTui?: () => Promise<SubagentTuiModule>;
	presentation?: SubagentCommandPresentation;
}

/** 注册 subagent 工具和命令，/run 进度呈现按需加载。 */
export function createSubagentExtension(
	{ loadTui, presentation }: SubagentExtensionOptions = {},
	binding?: { agentWorkspace: AgentBinding; prompt: PromptWorkspace },
): (pi: ExtensionAPI, telemetry?: ToolTelemetrySink) => void {
	const workspace = binding?.agentWorkspace ?? localAgentWorkspace;
	return function subagentExtension(pi, telemetry): void {
		const registerTool = createToolRegistrar(pi, telemetry);
		const executions = new SubagentExecutionRegistry();

		async function run(params: SubagentToolParams, ctx: ExtensionContext, { signal, onProgress, ...invocation }: SubagentCall) {
			const lease = executions.start(signal);
			try {
				return await executeSubagent(params, {
					...invocation,
					workspace: workspace(ctx), cwd: ctx.cwd, currentModel: ctx.model, sessionManager: ctx.sessionManager,
					activeTools: pi.getActiveTools(), allTools: pi.getAllTools(), thinkingLevel: pi.getThinkingLevel(),
					signal: lease.signal, ...(onProgress && { onProgress }),
					...(ctx.hasUI && { confirmWrite: (title, message) => ctx.ui.confirm(title, message) }),
				});
			} finally { lease.dispose(); }
		}

		registerTool({
			tool: {
				name: "subagent",
				exposure: "model-only",
				label: "subagent",
				description: "Delegate bounded tasks to configured agents.",
				promptSnippet: "delegate bounded tasks",
				parameters: subagentParams,
				async execute(toolCallId, params, signal, onUpdate, ctx) {
					if (process.env.PI_SUBAGENT_CHILD === "1") throw new Error("Recursive subagent calls are forbidden.");
					return run(params as SubagentToolParams, ctx, {
						toolCallId, signal,
						getSystemPrompt: () => ctx.getSystemPrompt(),
						onProgress: event => { if (event.phase !== "completed") onUpdate?.(event.result); },
					});
				},
			},
			repair: { pathFields: ["tasks.*.cwd"] },
			telemetry: subagentTelemetry,
		});

		// SDK 补全回调只传前缀；保留活动会话，在补全时读取当前信任。
		let active: ExtensionContext | undefined;
		pi.on("session_start", (_event, ctx) => { active = ctx; });
		pi.on("session_shutdown", () => {
			active = undefined;
			executions.abortAll();
		});
		pi.registerCommand("agents", {
			description: "List available subagents",
			handler: async (_args, ctx) => {
				ctx.ui.notify(await queryAgentsSummary(pi, { model: ctx.model, workspace: workspace(ctx) }), "info");
			},
		});

		pi.registerCommand("run", {
			description: 'Run subagents: /run scout "task" | reviewer "task"',
			async getArgumentCompletions(prefix) {
				if (!active) return null;
				// SDK 编辑器等待补全结果。工作区不可用时仍允许用户继续输入。
				try { return await completeAgents(prefix, workspace(active)); } catch { return null; }
			},
			handler: async (args, ctx) => {
				const parsed = parsePipeline(args);
				if ("error" in parsed) {
					ctx.ui.notify(parsed.error, "error");
					return;
				}

				const progressAdapter =
					ctx.mode === "tui" && loadTui !== undefined
						? (await loadTui()).createSubagentCommandProgressAdapter(ctx.ui)
						: undefined;
				const signal = presentation?.signal();
				try {
					const result = await run(parsed, ctx, {
						getSystemPrompt: () => readCurrentSystemPrompt(ctx, binding?.prompt),
						signal: signal && ctx.signal ? AbortSignal.any([signal, ctx.signal]) : signal ?? ctx.signal,
						onProgress: presentation?.onProgress ?? progressAdapter?.onProgress,
					});
					if (presentation !== undefined) {
						presentation.present(result);
						return;
					}
					if (ctx.mode === "tui") {
						pi.appendEntry(SUBAGENT_COMMAND_ENTRY, result);
						return;
					}
					ctx.ui.notify(result.content[0].text, result.isError ? "error" : "info");
				} finally {
					progressAdapter?.dispose();
				}
			},
		});

		pi.registerCommand("subagent-config", {
			description: "Show subagent config summary",
			handler: async (_args, ctx) => {
				ctx.ui.notify(await querySubagentConfigSummary(workspace(ctx).configCwd), "info");
			},
		});
	};
}

export default createSubagentExtension();
