import type { Model, Api } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SessionManager } from "../../session/manager.ts";
import type { WorkspaceModels } from "../../model-services/workspace-models.ts";

export interface DialogOptions {
	signal?: AbortSignal;
	timeout?: number;
	blockedKind?: "permission";
}

export interface SessionUI {
	notify(message: string, type?: "info" | "warning" | "error"): void;
	input(title: string, placeholder?: string, options?: DialogOptions): Promise<string | undefined>;
	select(title: string, options: string[], dialog?: DialogOptions): Promise<string | undefined>;
}

export interface CommandNotifications { ui: Pick<SessionUI, "notify"> }

export interface ToolContext {
	cwd: string;
	model: Model<Api> | undefined;
	thinkingLevel: ThinkingLevel;
	signal: AbortSignal | undefined;
	isProjectTrusted(): boolean;
	sessionManager: Pick<SessionManager, "getBranch" | "getSessionId" | "getSessionFile" | "buildSessionProjection">;
}
export interface GateContext extends ToolContext {
	mode: "print" | "tui" | "gui";
	hasUI: boolean;
	ui: SessionUI;
	modelRegistry: { getAll(): Model<Api>[]; streamSimple: WorkspaceModels["stream"] };
}
