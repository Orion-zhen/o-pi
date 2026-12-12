import type { RemoteProtocol } from "../../../harness/workspace/remote/connections/registry.ts";
import type { Attention } from "../../../harness/integrations/attention.ts";
import type { StatsSnapshot } from "../../../harness/observability/stats/types.ts";
import type { LiveTelemetryReport } from "../../../harness/observability/telemetry/report/types.ts";
import type { GuiConfigDocument } from "../config/preferences.ts";
import type { GuiOfflineHistory, GuiSessionActivity, GuiSessionTab, GuiSnapshot, GuiSessionInfo, GuiWorkspaceInfo, GuiDialog, GuiNotice, GuiPanel } from "./state.ts";

export const WEB_SERVER_RESTARTED = 4001;

export type FeedbackTone = "info" | "success" | "warning" | "error";

export type GuiEvent =
	| { type: "notification"; value: Attention }
	| { type: "sessionAttention"; value: Attention }
	| { type: "selected"; session: { id: string; cwd: string; path: string } | null; draftFrom?: string }
	| { type: "navigationComplete"; id: number }
	| { type: "startupError"; message: string }
	| { type: "activity"; value: GuiSessionActivity[] }
	| { type: "sessionsDeleted"; ids: string[]; paths: string[] }
	| { type: "feedback"; message: string; tone: FeedbackTone }
	| { type: "guiConfig"; value: GuiConfigDocument }
	| { type: "workspaceRoot"; path: string }
	| { type: "remoteProtocols"; value: RemoteProtocol[] }
	| { type: "sessionStats"; sessionId: string; value: StatsSnapshot }
	| { type: "telemetry"; sessionId: string; value: LiveTelemetryReport }
	| { type: "sessionTab"; tab: GuiSessionTab }
	| { type: "offlineHistory"; value: GuiOfflineHistory }
	| { type: "snapshot"; value: GuiSnapshot | null }
	| { type: "sessions"; value: GuiSessionInfo[] }
	| { type: "historyInvalidated"; workspaces: string[] | null }
	| { type: "workspaces"; value: GuiWorkspaceInfo[] }
	| { type: "dialogs"; value: GuiDialog[] }
	| { type: "notices"; value: GuiNotice[] }
	| { type: "panel"; panel: GuiPanel }
	| { type: "editor"; sessionId: string; text: string; mode: "replace" | "prepend" }
	| { type: "download"; name: string; content: string; mimeType: string }
	| { type: "auth"; value: import("@earendil-works/pi-ai").AuthEvent | null }
	| { type: "close" };

export type GuiHostEvent = GuiEvent
	// appendOnly 标记相对上次投影的纯追加，不进入传输协议。
	| { type: "stream"; sessionId: string; value: GuiSnapshot["streamingMessage"]; appendOnly: boolean };
