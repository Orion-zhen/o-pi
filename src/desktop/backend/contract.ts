import type { SessionActivity } from "../../protocol/session-snapshot.ts";
import type { FeedbackTone } from "../../protocol/events.ts";
import type { GuiDelivery } from "../../gui/shared/protocol/sync.ts";
import type { GuiControl } from "../../gui/shared/protocol/connection.ts";

export interface GuiInput { value: unknown; sessionId: unknown }
export type ResourceCall =
	| { kind: "resourceBlock"; token: string; position: number; length: number }
	| { kind: "resource"; token: string };
export type BackendRequest = { id: number } & (
	| { kind: "action"; input: GuiInput; traced: boolean }
	| { kind: "query"; input: GuiInput }
	| ResourceCall
	| { kind: "activeSessions" }
);

export type BackendControl = Exclude<GuiControl, { kind: "observe" }>
	| { kind: "cancelResource"; id: number }
	| { kind: "subscribe" | "unsubscribe" }
	| { kind: "feedback"; message: string; tone: FeedbackTone };

export type BackendCommand = BackendRequest | BackendControl | { kind: "dispose" };

export type DesktopActivity = Pick<SessionActivity, "sessionId" | "state" | "completedAt">;

export type DesktopEvent =
	| { kind: "ready" }
	| { kind: "activity"; value: DesktopActivity[] }
	| { kind: "preventSleep"; enabled: boolean }
	| { kind: "selectedDirectory"; cwd: string }
	| { kind: "workspaces"; paths: string[] }
	| { kind: "webError"; message: string }
	| { kind: "delivery"; value: GuiDelivery; at: number };

export type BackendMessage = DesktopEvent
	| { kind: "requestReceived"; id: number; at: number }
	| { kind: "userAvailable"; sessionId: string; userTimestamp: number; at: number }
	| { kind: "result"; id: number; value: unknown }
	| { kind: "error"; id: number; message: string };
