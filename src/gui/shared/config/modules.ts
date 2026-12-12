export const moduleConfigIds = ["model", "tools", "notices", "resources", "autoTitle", "shellTools", "fileTools", "webTools", "approvalGate", "subagent", "lsp", "discordPresence"] as const;
export type ModuleConfigId = typeof moduleConfigIds[number];

export interface ModuleConfigDocument {
	path: string;
	content: string | null;
	defaults: Record<string, unknown>;
	schema: Record<string, unknown>;
}
