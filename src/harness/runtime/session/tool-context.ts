import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type ToolContext = Pick<ExtensionContext, "cwd" | "model" | "thinkingLevel" | "signal" | "isProjectTrusted"> & {
	sessionManager: Pick<ExtensionContext["sessionManager"], "getBranch" | "getSessionId" | "getSessionFile" | "buildSessionProjection">;
};
export type GateContext = ToolContext & Pick<ExtensionContext, "mode" | "hasUI" | "ui"> & {
	modelRegistry: Pick<ExtensionContext["modelRegistry"], "getAll" | "streamSimple">;
};
