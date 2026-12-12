import type { SessionEntry } from "../../session/history/types.ts";
import type { ContextUsage } from "../../context/budget.ts";
import type { ToolInfo } from "../../tools/discovery/directory.ts";
import type { BuildSystemPromptOptions } from "../../context/system-prompt/options.ts";
import type { Api, Message, Model, ToolResultMessage } from "@earendil-works/pi-ai";
import { buildContextBreakdown } from "./context-breakdown.ts";
import type { StatsSnapshot, ToolStats } from "./types.ts";
import { summarizeSessionUsage } from "./usage.ts";

export interface StatsPiApi {
	getAllTools(): ToolInfo[];
	getActiveTools(): string[];
	getThinkingLevel(): string;
}

export interface StatsQueryPort {
	sessionId: string;
	sessionFile: string | null;
	warming: StatsSnapshot["warming"];
	cwd: string;
	model: Model<Api> | undefined;
	getEntries(): SessionEntry[];
	getBranch(): SessionEntry[];
	isIdle(): boolean;
	getContextUsage(): ContextUsage | undefined;
	getSystemPrompt(): string;
	getSystemPromptOptions(): BuildSystemPromptOptions;
}

/** 从 Pi 公开 API 读取当前会话统计，不写 session entry。 */
export async function collectStatsSnapshot(port: StatsQueryPort, pi: StatsPiApi): Promise<StatsSnapshot> {
	const entries = port.getEntries();
	const branchEntries = port.getBranch();
	const messages = entries.map((entry) => (entry.type === "message" ? entry.message : undefined)).filter((message): message is Message => message !== undefined);
	const { usage, cache, byModel } = summarizeSessionUsage(entries);
	const allTools = pi.getAllTools();
	const model = port.model;
	const contextUsage = port.getContextUsage();
	const systemPromptOptions = port.getSystemPromptOptions();
	const hidden = new Set(systemPromptOptions.hiddenTools);
	const activeTools = pi.getActiveTools().filter((name) => !hidden.has(name));

	return {
		session: {
			sessionId: port.sessionId,
			sessionFile: port.sessionFile,
			totalMessages: messages.length,
			cwd: port.cwd,
			...(model && {
				modelId: model.id, modelProvider: model.provider, modelReasoning: model.reasoning,
			}),
			thinkingLevel: pi.getThinkingLevel(),
			status: port.isIdle() ? "ready" : "running",
			userTurns: entries.filter((entry) => entry.type === "message" && entry.message.role === "user").length,
			assistantTurns: entries.filter((entry) => entry.type === "message" && entry.message.role === "assistant").length,
		},
		usage,
		byModel,
		cache,
		warming: port.warming,
		context: await buildContextBreakdown({
			usage: contextUsage,
			systemPrompt: port.getSystemPrompt(),
			activeTools,
			allTools,
			branchEntries,
			model,
			contextFiles: systemPromptOptions.contextFiles ?? [],
		}),
		tools: collectTools(messages, activeTools.length, allTools.length),
		generatedAt: new Date().toISOString(),
	};
}

export function collectTools(messages: Message[], activeCount: number, totalCount: number): ToolStats {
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
		byName: [...byName.entries()]
			.map(([name, value]) => ({
				name,
				calls: value.calls,
				...(value.failures > 0 ? { failures: value.failures } : {}),
				...(value.outputChars > 0 ? { outputChars: value.outputChars } : {}),
			}))
			.sort((left, right) => right.calls - left.calls || left.name.localeCompare(right.name)),
	};
}

function ensureToolStats(map: Map<string, { calls: number; failures: number; outputChars: number }>, name: string): { calls: number; failures: number; outputChars: number } {
	const existing = map.get(name);
	if (existing !== undefined) return existing;
	const created = { calls: 0, failures: 0, outputChars: 0 };
	map.set(name, created);
	return created;
}

function countContentChars(content: ToolResultMessage["content"]): number {
	return content.reduce((total, part) => total + (part.type === "text" ? [...part.text].length : part.data.length), 0);
}
