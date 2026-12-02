export const moduleConfigIds = ["autoTitle", "shellTools", "fileTools", "webTools", "approvalGate", "subagent", "lsp", "discordPresence", "tui"] as const;
export type ModuleConfigId = typeof moduleConfigIds[number];

export interface ModuleConfigDocument {
	path: string;
	content: string | null;
	defaults: string;
	schema: Record<string, unknown>;
}
