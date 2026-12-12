import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SessionRecovery } from "../../../harness/session/recovery.ts";
import type { CacheWarmingMode } from "../../../harness/models/requests/cache-warming-mode.ts";
import type { AutoTitleState } from "../../../harness/session/auto-title/session.ts";
import type { CodexSpeed } from "../../../harness/models/codex-speed/types.ts";
import type { UsageSnapshot } from "../../../harness/models/usage/types.ts";
import type { ApprovalVariable, ApprovalChoice, ReviewState } from "../../../harness/tools/approval/review/dialog-types.ts";
import type { targetApprovalDetails } from "../../../harness/tools/approval/presentation.ts";
import type { ApprovalUnit } from "../../../harness/tools/approval/types.ts";
import type { GuiEntry, GuiMessage, GuiNestedCalls, GuiToolOutput } from "../messages/types.ts";
import type { GuiToolSelectionItem } from "../config/mcp.ts";
import type { ToolPreset } from "../../../harness/tools/defaults/types.ts";

import { queueModes } from "../../../harness/runtime/interactive/actions.ts";
export { queueModes };

export type SessionTarget = { id: string } | { path: string };

export interface GuiShellApproval {
	shell: "bash" | "powershell";
	environment: ApprovalVariable[];
	cwd: string;
	command: string;
	items: { action: ApprovalUnit["action"]; kind: ApprovalUnit["target"]["kind"]; target: string; reason: string }[];
}
export interface GuiDialogOption<T extends string = string> { label: string; value: T }
export const RETRY_APPROVAL_REVIEW = "Retry review";
type ApprovalStage = { kind: "choose"; review?: ReviewState } | { kind: "instruction"; token: string };
export type GuiSudoStage = { kind: "waiting" } | { kind: "prompting"; token: string; account: string; retry: boolean } | { kind: "submitted"; account: string };
export type GuiApprovalContent = { title: string; options: readonly GuiDialogOption<ApprovalChoice>[] } & (
	| { kind: "toolApproval"; stage: ApprovalStage; approval: ReturnType<typeof targetApprovalDetails>; reason: string }
	| { kind: "shellApproval"; approval: GuiShellApproval; stage: ApprovalStage | GuiSudoStage }
);
export type GuiDialogContent = GuiApprovalContent | { title: string } & (
	| { kind: "select"; options: readonly GuiDialogOption[] }
	| { kind: "confirm"; message: string }
	| { kind: "input" | "secret"; initial: string; placeholder: string }
	| { kind: "editor"; initial: string }
);
export type GuiDialog<T extends GuiDialogContent = GuiDialogContent> = T & { id: string; deadline: number | null };
export interface GuiNotice {
	id: string;
	type: "info" | "warning" | "error";
	text: string;
	/** 到达时时间线已有条目数，用于内联插入位置。 */
	anchor: number;
}
export interface GuiModel {
	provider: string;
	id: string;
	name: string;
	label?: string;
	rank?: number;
	contextWindow: number;
	thinking: {
		levels: ModelThinkingLevel[];
		resolved: Record<string, ModelThinkingLevel>;
	};
}
export interface GuiWorkspaceInfo {
	path: string;
	exists: boolean | null;
	home?: { username: string; suffix: string };
}
export interface GuiSessionActivity {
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
export interface GuiSessionInfo {
	path: string;
	cwd: string;
	title: string;
	modified: string;
}
export interface GuiLiveTool {
	toolCallId: string;
	toolName: string;
	args: unknown;
	output: GuiToolOutput | undefined;
	nestedCalls?: GuiNestedCalls;
	completion?: { isError: boolean; durationMs?: number };
}

export interface GuiSnapshot {
	cwd: string;
	leafId: string | null;
	sessionId: string;
	name: string;
	titleGeneration: Exclude<AutoTitleState, undefined> | null;
	remoteDisconnected: boolean;
	canSubmit: boolean;
	canChangeSession: boolean;
	running: boolean;
	commandRunning: boolean;
	liveTools: GuiLiveTool[];
	streaming: boolean;
	retrying: boolean;
	compacting: SessionRecovery["summaryStatus"];
	contextEntryIds: string[];
	history: string[];
	streamingMessage: GuiMessage | null;
	entries: GuiEntry[];
	model: GuiModel | null;
	codexSpeed: CodexSpeed | null;
	models: GuiModel[];
	scopedModels: string[];
	modelScopeChanged: boolean;
	modelServicesRevision: number;
	defaultModel: { provider: string | null; id: string | null; thinking: ThinkingLevel | null };
	thinking: ThinkingLevel;
	thinkingLevels: ThinkingLevel[];
	context: { tokens: number | null; contextWindow: number; percent: number | null } | null;
	stats: { tokens: number; cost: number; costFromProvider: boolean };
	queue: { steering: readonly string[]; followUp: readonly string[] };
	cacheWarmingModes: readonly CacheWarmingMode[];
	settings: {
		cacheWarming: CacheWarmingMode;
		compaction: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
		retry: boolean;
		steering: typeof queueModes[number];
		followUp: typeof queueModes[number];
		autoResize: boolean;
		blockImages: boolean;
	};
	commands: { name: string; description: string; origin?: string }[];
	tools: (GuiToolSelectionItem & { callable: boolean })[];
	modelTools: string[];
	toolDefaultsChanged: boolean | null;
	toolPreset: ToolPreset | null;
	providers: { id: string; name: string; apiKey: boolean; oauth: boolean; authenticated: boolean }[];
	bashCommand: string | null;
	bashOutput: string;
}
export type GuiOfflineHistory = Pick<GuiSnapshot, "sessionId" | "name" | "entries" | "contextEntryIds" | "leafId"> & { connectionError: string };
export type GuiSessionTab = "tree" | "stats" | "telemetry";
export type GuiPanel =
	| { kind: "model" | "tools" | "sessions" | "auth" | "import" | "help" }
	| { kind: "settings"; category?: "mcp" }
	| { kind: "system" | "lastReply"; text: string }
	| { kind: "usage"; value: UsageSnapshot | "aborted" };
