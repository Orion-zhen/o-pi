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
	const byName = new Map<string, { calls: number; failures: number; outputChars: number }>();
	let calls = 0;
	let successes = 0;
	let failures = 0;

	for (const message of messages) {
		if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type !== "toolCall") continue;
				calls += 1;
				const stats = ensureToolStats(byName, part.name);
				stats.calls += 1;
			}
		} else if (message.role === "toolResult") {
			const stats = ensureToolStats(byName, message.toolName);
			stats.outputChars += countContentChars(message.content);
			if (message.isError) {
				failures += 1;
				stats.failures += 1;
			} else successes += 1;
		}
	}

	return {
		activeCount,
		totalCount,
		calls,
		results: successes + failures,
		...(successes + failures > 0 ? { successes, failures } : {}),
		byName: [...byName].map(([name, value]) => ({
			name, calls: value.calls,
			...(value.failures > 0 ? { failures: value.failures } : {}),
			...(value.outputChars > 0 ? { outputChars: value.outputChars } : {}),
		})),
	};
}

function ensureToolStats(map: Map<string, { calls: number; failures: number; outputChars: number }>, name: string): { calls: number; failures: number; outputChars: number } {
	const existing = map.get(name);
	if (existing !== undefined) return existing;
	const created = { calls: 0, failures: 0, outputChars: 0 };
	map.set(name, created);
	return created;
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
