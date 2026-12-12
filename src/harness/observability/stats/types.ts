import type { CacheWarmingStatus } from "../../models/requests/cache-warmer.ts";
import type { CacheWarmingMode } from "../../models/requests/cache-warming-mode.ts";

/** /stats 展示的当前会话只读快照。 */
export interface StatsSnapshot {
	session: SessionStats;
	usage: UsageStats;
	byModel: UsageGroup[];
	cache: CacheStats;
	warming: CacheWarmingStatus & { mode: CacheWarmingMode };
	context: ContextStats;
	tools: ToolStats;
	generatedAt: string;
}

/** 会话、模型和运行状态；缺失字段由 renderer 隐藏。 */
export interface SessionStats {
	sessionId: string;
	sessionFile: string | null;
	totalMessages: number;
	cwd: string;
	modelId?: string;
	modelProvider?: string;
	modelReasoning?: boolean;
	thinkingLevel: string;
	status: "ready" | "running";
	userTurns: number;
	assistantTurns: number;
}

/** 会话总用量包含后台请求，轮次指标只计 assistant。费用来源沿用 SDK。 */
export interface UsageTotals {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	reasoningTokens?: number;
	imageOutputTokens?: number;
	cacheWrite1hTokens?: number;
	totalObservedTokens: number;
	costUsd?: number;
	costFromProvider?: boolean;
}

export type UsageGroup = UsageTotals & UsageSource;
export type UsageSource = (
	| { kind: "model"; provider: string; model: string }
	| { kind: "summary" | "tool" }
);

export interface UsageStats extends UsageTotals {
	lastTurnTokens?: number;
	averageTokensPerAssistantTurn?: number;
	lastCostUsd?: number;
	lastCostFromProvider?: boolean;
	cacheWarming?: { requests: number; tokens: number; costUsd: number; costFromProvider?: boolean };
}

/** 对话请求的缓存命中率，单位为百分比。不包含后台保温。 */
export interface CacheStats {
	latestHitRate?: number;
	totalHitRate?: number;
	readWriteRatio?: number;
}

/** 当前请求窗口 context 拆分；items 多为估算，confidence 标明整体可信度。 */
export interface ContextStats {
	totalTokens?: number;
	contextWindow?: number;
	percent?: number;
	remainingTokens?: number;
	confidence: "estimated" | "mixed";
	items: ContextBreakdownItem[];
	notes: string[];
}

/** 各来源的 token 数都是估算值。 */
export interface ContextBreakdownItem {
	id:
		| "system"
		| "tool_definitions"
		| "project_context"
		| "subagents"
		| "skills"
		| "conversation_history"
		| "tool_calls"
		| "tool_outputs"
		| "current_user"
		| "unknown_delta";
	label: string;
	tokens: number;
	share?: number;
	note?: string;
}

/** 工具启用与调用统计；调用数据来自公开 session message。 */
export interface ToolStats {
	activeCount: number;
	totalCount: number;
	calls: number;
	results: number;
	successes?: number;
	failures?: number;
	byName: Array<{
		name: string;
		calls: number;
		failures?: number;
		durationMs?: number;
		outputChars?: number;
	}>;
}
