import type { RemoteProtocol } from "../harness/workspace/remote/connections/registry.ts";
import type { Attention } from "../harness/integrations/attention.ts";
import type { StatsSnapshot } from "../harness/observability/stats/types.ts";
import type { LiveTelemetryReport } from "../harness/observability/telemetry/report/types.ts";
import type { GuiConfigDocument } from "./config/preferences.ts";
import type { OfflineHistory, SessionActivity, SessionSnapshot, WorkspaceInfo } from "./session-snapshot.ts";
import type { ClientPanel } from "./panels.ts";
import type { PromptInput } from "./session-actions.ts";
import type { SessionDialog, SessionNotice } from "./dialogs.ts";
import type { SessionInfo } from "../harness/session/history/types.ts";

export type FeedbackTone = "info" | "success" | "warning" | "error";

export type ClientEvent =
	| { type: "notification"; value: Attention }
	| { type: "sessionAttention"; value: Attention }
	| { type: "selected"; session: { id: string; cwd: string; path: string } | null; draftFrom?: string }
	| { type: "navigationComplete"; id: number }
	| { type: "startupError"; message: string }
	| { type: "activity"; value: SessionActivity[] }
	| { type: "sessionsDeleted"; ids: string[]; paths: string[] }
	| { type: "feedback"; message: string; tone: FeedbackTone }
	| { type: "guiConfig"; value: GuiConfigDocument }
	| { type: "workspaceRoot"; path: string }
	| { type: "remoteProtocols"; value: RemoteProtocol[] }
	| { type: "sessionStats"; sessionId: string; value: StatsSnapshot }
	| { type: "telemetry"; sessionId: string; value: LiveTelemetryReport }
	| { type: "offlineHistory"; value: OfflineHistory }
	| { type: "snapshot"; value: SessionSnapshot | null }
	| { type: "sessions"; value: SessionInfo[] }
	| { type: "historyInvalidated"; workspaces: string[] | null }
	| { type: "workspaces"; value: WorkspaceInfo[] }
	| { type: "dialogs"; value: SessionDialog[] }
	| { type: "notices"; value: SessionNotice[] }
	| { type: "panel"; panel: ClientPanel }
	| { type: "editor"; sessionId: string; text: string; mode: "replace" | "prepend"; images?: PromptInput["images"] }
	| { type: "download"; name: string; content: string; mimeType: string }
	| { type: "auth"; value: import("@earendil-works/pi-ai").AuthEvent | null };

export type HostEvent = ClientEvent
	// appendOnly 标记相对上次投影的纯追加，不进入传输协议。
	| { type: "stream"; sessionId: string; value: SessionSnapshot["streamingMessage"]; appendOnly: boolean };
