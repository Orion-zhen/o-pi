import type { ContextUsage } from "../harness/context/budget.ts";
import type { UsageTotals } from "../harness/observability/stats/types.ts";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SessionInput } from "../harness/session/turn/input.ts";
import type { SessionRecovery } from "../harness/session/recovery.ts";
import type { SessionPreferences } from "../harness/session/settings/types.ts";
import type { AutoTitleState } from "../harness/session/auto-title/session.ts";
import type { CodexSpeed } from "../harness/models/codex-speed/types.ts";
import type { HistoryEntry, ChatMessage, NestedCallsView, ToolOutputView } from "./messages.ts";
import type { ToolSelectionItem } from "./config/mcp.ts";
import type { ToolPreset } from "../harness/tools/defaults/types.ts";

export type SessionTarget = { id: string } | { path: string };
export interface ModelInfo {
	provider: string;
	id: string;
	name: string;
	label?: string;
	rank: number;
	contextWindow: number;
	thinking: {
		levels: ModelThinkingLevel[];
		resolved: Record<string, ModelThinkingLevel>;
	};
}
export interface WorkspaceInfo {
	path: string;
	exists: boolean | null;
	inUse?: true;
	home?: { username: string; suffix: string };
}
export interface SessionActivity {
	sessionId: string;
	/** 未落盘时为 null。首次落盘后保留路径，以区分外部删除与未落盘。 */
	path: string | null;
	cwd: string;
	/** 运行实例的显式名称。历史列表优先采用磁盘摘要。 */
	title: string;
	titleGeneration?: AutoTitleState;
	state: "loading" | "running" | "waiting" | "idle";
	completedAt: number;
	modified: string;
}
export type LiveTool = { toolCallId: string; nestedCalls?: NestedCallsView } & (
	| { isError?: never; output: ToolOutputView | undefined; durationMs?: never }
	| { isError: boolean; output: ToolOutputView; durationMs?: number }
);

export interface CommandInfo {
	name: string;
	description: string;
	argumentHint?: string;
	origin?: string;
}

export interface SessionSnapshot {
	cwd: string;
	homeDirectory: string;
	leafId: string | null;
	sessionId: string;
	name: string;
	titleGeneration: Exclude<AutoTitleState, undefined> | null;
	remoteDisconnected: boolean;
	canSubmit: boolean;
	canChangeSession: boolean;
	running: boolean;
	canResume: boolean;
	pausing: boolean;
	liveTools: LiveTool[];
	streaming: boolean;
	retrying: boolean;
	compacting: SessionRecovery["summaryStatus"];
	contextEntryIds: string[];
	inputHistory: string[];
	streamingMessage: ChatMessage | null;
	entries: HistoryEntry[];
	model: ModelInfo | null;
	codexSpeed: CodexSpeed | null;
	models: ModelInfo[];
	scopedModels: string[];
	modelScopeChanged: boolean;
	modelServicesRevision: number;
	defaultModel: { provider: string | null; id: string | null; thinking: ModelThinkingLevel };
	thinking: ThinkingLevel;
	context: ContextUsage | null;
	stats: UsageTotals & { latestHitRate?: number };
	queue: SessionInput["queue"];
	settings: SessionPreferences;
	commands: CommandInfo[];
	tools: (ToolSelectionItem & { callable: boolean })[];
	modelTools: string[];
	toolDefaultsChanged: boolean | null;
	toolPreset: ToolPreset | null;
	providers: { id: string; name: string; apiKey: boolean; oauth: boolean; authenticated: boolean }[];
	bashCommand: string | null;
	bashOutput: string;
}
export type OfflineHistory = Pick<SessionSnapshot, "sessionId" | "name" | "entries" | "contextEntryIds" | "leafId"> & { connectionError: string };
