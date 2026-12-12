import type { Model, Api } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SessionManager } from "../history/manager.ts";
import type { WorkspaceModels } from "../../models/workspace-models.ts";

export interface DialogOptions {
	signal?: AbortSignal;
	timeout?: number;
}

export interface SessionUI {
	notify(message: string, type?: "info" | "warning" | "error"): void;
	input(title: string, placeholder?: string, options?: DialogOptions & { initial?: string }): Promise<string | undefined>;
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
	hasUI: boolean;
	ui: SessionUI;
	modelRegistry: { getAll(): Model<Api>[]; streamSimple: WorkspaceModels["stream"] };
}
