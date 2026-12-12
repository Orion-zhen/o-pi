import type { ModelPanel } from "../../interactive/commands.ts";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SessionInput } from "../../../session/turn/input.ts";
import type { SessionRecovery } from "../../../session/recovery.ts";
import type { SessionPreferences } from "../../../session/settings/types.ts";
import type { AutoTitleState } from "../../../session/auto-title/session.ts";
import type { CodexSpeed } from "../../../models/codex-speed/types.ts";
import type { UsageSnapshot } from "../../../models/usage/types.ts";
import type { ApprovalVariable, ApprovalChoice, ReviewState } from "../../../tools/approval/review/dialog-types.ts";
import type { targetApprovalDetails } from "../../../tools/approval/presentation.ts";
import type { ApprovalUnit } from "../../../tools/approval/types.ts";
import type { HistoryEntry, ChatMessage, NestedCallsView, ToolOutputView } from "../messages/types.ts";
import type { ToolSelectionItem } from "../config/mcp.ts";
import type { ToolPreset } from "../../../tools/defaults/types.ts";

export type SessionTarget = { id: string } | { path: string };

export interface ShellApprovalDetails {
	shell: "bash" | "powershell";
	environment: ApprovalVariable[];
	cwd: string;
	command: string;
	items: { action: ApprovalUnit["action"]; kind: ApprovalUnit["target"]["kind"]; target: string; reason: string }[];
}
export interface DialogOption<T extends string = string> { label: string; value: T }
export const RETRY_APPROVAL_REVIEW = "Retry review";
type ApprovalStage = { kind: "choose"; review?: ReviewState } | { kind: "instruction"; token: string };
export type SudoStage = { kind: "waiting" } | { kind: "prompting"; token: string; account: string; retry: boolean } | { kind: "submitted"; account: string };
export type ApprovalContent = { title: string; options: readonly DialogOption<ApprovalChoice>[] } & (
	| { kind: "toolApproval"; stage: ApprovalStage; approval: ReturnType<typeof targetApprovalDetails>; reason: string }
	| { kind: "shellApproval"; approval: ShellApprovalDetails; stage: ApprovalStage | SudoStage }
);
export type DialogContent = ApprovalContent | { title: string } & (
	| { kind: "select"; options: readonly DialogOption[] }
	| { kind: "input" | "secret"; initial: string; placeholder: string }
);
export type SessionDialog<T extends DialogContent = DialogContent> = T & { id: string; deadline: number | null };
export interface SessionNotice {
	id: string;
	type: "info" | "warning" | "error";
	text: string;
	/** 到达时时间线已有条目数，用于内联插入位置。 */
	anchor: number;
}
export interface ModelInfo {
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
export interface WorkspaceInfo {
	path: string;
	exists: boolean | null;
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
export interface SessionInfo {
	path: string;
	cwd: string;
	title: string;
	modified: string;
}
export interface LiveTool {
	toolCallId: string;
	output: ToolOutputView | undefined;
	nestedCalls?: NestedCallsView;
	completion?: { isError: boolean; durationMs?: number };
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
	liveTools: LiveTool[];
	streaming: boolean;
	retrying: boolean;
	compacting: SessionRecovery["summaryStatus"];
	contextEntryIds: string[];
	history: string[];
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
	context: { tokens: number | null; contextWindow: number; percent: number | null } | null;
	stats: { tokens: number; cost: number; costFromProvider: boolean };
	queue: SessionInput["queue"];
	settings: SessionPreferences;
	commands: { name: string; description: string; origin?: string }[];
	tools: (ToolSelectionItem & { callable: boolean })[];
	modelTools: string[];
	toolDefaultsChanged: boolean | null;
	toolPreset: ToolPreset | null;
	providers: { id: string; name: string; apiKey: boolean; oauth: boolean; authenticated: boolean }[];
	bashCommand: string | null;
	bashOutput: string;
}
export type OfflineHistory = Pick<SessionSnapshot, "sessionId" | "name" | "entries" | "contextEntryIds" | "leafId"> & { connectionError: string };
export type SessionTab = "tree" | "stats" | "telemetry";
export type ClientPanel =
	| ModelPanel
	| { kind: "tools" | "auth" | "import" | "help" }
	| { kind: "sessions" }
	| { kind: "settings"; category?: "mcp" }
	| { kind: "system"; text: string }
	| { kind: "lastReply"; text: string }
	| { kind: "usage"; value: UsageSnapshot | "aborted" };
