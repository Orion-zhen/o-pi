import type { SessionActivity } from "../../harness/runtime/presentation/protocol/state.ts";
import type { FeedbackTone } from "../../harness/runtime/presentation/protocol/events.ts";
import type { GuiDelivery } from "../../gui/shared/protocol/sync.ts";
import type { GuiControl } from "../../gui/shared/protocol/connection.ts";

export type BackendCall =
	| { kind: "action" | "query"; value: unknown }
	| { kind: "resourceBlock"; token: string; position: number; length: number }
	| { kind: "resource"; token: string }
	| { kind: "activeSessions" };
export type BackendRequest = BackendCall & { id: number; traced: boolean };

export type BackendControl = GuiControl
	| { kind: "cancelResource"; id: number }
	| { kind: "subscribe" | "unsubscribe" }
	| { kind: "feedback"; message: string; tone: FeedbackTone };

export type BackendCommand = BackendRequest | BackendControl | { kind: "dispose" };

export type DesktopActivity = Pick<SessionActivity, "sessionId" | "state" | "completedAt">;

export type BackendMessage =
	| { kind: "ready" }
	| { kind: "activity"; value: DesktopActivity[] }
	| { kind: "preventSleep"; enabled: boolean }
	| { kind: "selectedDirectory"; cwd: string }
	| { kind: "workspaces"; paths: string[] }
	| { kind: "webError"; message: string }
	| { kind: "delivery"; value: GuiDelivery; at: number }
	| { kind: "requestReceived"; id: number; at: number }
	| { kind: "userAvailable"; sessionId: string; userTimestamp: number; at: number }
	| { kind: "result"; id: number; value: unknown }
	| { kind: "error"; id: number; message: string };
