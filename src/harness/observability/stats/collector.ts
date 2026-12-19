import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import type { HarnessWorkspace } from "../../session/workspace.ts";
import { contextUsage } from "../../context/budget.ts";
import { buildContextBreakdown } from "./context-breakdown.ts";
import type { StatsSnapshot, ToolStats } from "./types.ts";
import { summarizeSessionUsage } from "./usage.ts";

/** 用量和调用统计覆盖全会话，上下文统计只看当前分支。 */
export async function sessionStats(session: WorkspaceSession, workspace: HarnessWorkspace, signal: AbortSignal): Promise<StatsSnapshot> {
	signal.throwIfAborted();
	const systemPrompt = await session.readSystemPrompt();
	signal.throwIfAborted();
	const { sessionManager, loadout, model, thinkingLevel } = session;
	const entries = sessionManager.getEntries();
	const projection = sessionManager.buildSessionProjection();
	const messages = entries.flatMap(entry => entry.type === "message" ? [entry.message] : []);
	const usage = summarizeSessionUsage(entries, session.modelRuntime);
	const toolCount = loadout.getAllTools().length;
	const activeTools = session.state.tools.filter(tool => !loadout.isHidden(tool.name));
	const contextWindow = model?.contextWindow ?? 0;

	return {
		session: {
			sessionId: session.sessionId,
			sessionFile: sessionManager.persistedFile ?? null,
			totalMessages: messages.length,
			cwd: workspace.site.cwd({ cwd: session.cwd }),
			...(model && { modelId: model.id, modelProvider: model.provider, modelReasoning: model.reasoning }),
			thinkingLevel,
			status: session.isIdle ? "ready" : "running",
			userTurns: messages.filter(m => m.role === "user").length,
			assistantTurns: messages.filter(m => m.role === "assistant").length,
		},
		...usage,
		warming: { mode: session.settingsManager.session.global.cache_warming, ...session.cacheWarmingStatus },
		context: await buildContextBreakdown({
			usage: contextWindow > 0 ? contextUsage(projection, contextWindow) : undefined,
			systemPrompt, activeTools, model, messages: projection.messages,
		}, signal),
		tools: collectTools(messages, activeTools.length, toolCount),
		generatedAt: new Date().toISOString(),
	};
}

function collectTools(messages: AgentMessage[], activeCount: number, totalCount: number): ToolStats {
	const byName = new Map<string, Required<ToolStats["byName"][number]>>();
	function tool(name: string) {
		const stats = byName.get(name) ?? { name, calls: 0, failures: 0, outputChars: 0 };
		byName.set(name, stats);
		return stats;
	}
	let results = 0;

	for (const message of messages) {
		if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type === "toolCall") tool(part.name).calls++;
			}
		} else if (message.role === "toolResult") {
			results++;
			const stats = tool(message.toolName);
			stats.outputChars += countContentChars(message.content);
			if (message.isError) stats.failures++;
		}
	}

	const rows = [...byName.values()];
	const failures = rows.reduce((sum, row) => sum + row.failures, 0);
	return {
		activeCount,
		totalCount,
		calls: rows.reduce((sum, row) => sum + row.calls, 0),
		results,
		...(results > 0 && { successes: results - failures, failures }),
		byName: rows.map(({ name, calls, failures, outputChars }) => ({
			name, calls,
			...(failures > 0 && { failures }),
			...(outputChars > 0 && { outputChars }),
		})),
	};
}

const outputChars = new WeakMap<ToolResultMessage["content"], number>();

function countContentChars(content: ToolResultMessage["content"]): number {
	const cached = outputChars.get(content);
	if (cached !== undefined) return cached;
	let chars = 0;
	for (const part of content) {
		if (part.type === "image") chars += part.data.length;
		else for (const _ of part.text) chars++;
	}
	outputChars.set(content, chars);
	return chars;
}
