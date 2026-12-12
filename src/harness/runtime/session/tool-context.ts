import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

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

export type ToolContext = Pick<ExtensionContext, "cwd" | "model" | "thinkingLevel" | "signal" | "isProjectTrusted"> & {
	sessionManager: Pick<ExtensionContext["sessionManager"], "getBranch" | "getSessionId" | "getSessionFile" | "buildSessionProjection">;
};
export type GateContext = ToolContext & Pick<ExtensionContext, "mode" | "hasUI"> & {
	ui: SessionUI | ExtensionContext["ui"];
	modelRegistry: Pick<ExtensionContext["modelRegistry"], "getAll" | "streamSimple">;
};
