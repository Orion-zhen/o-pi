import type { Skill } from "../skills/types.ts";

export interface SystemPromptOptions {
	selectedTools: string[];
	visibleTools: string[];
	toolGuidelines: string[];
	discovery: { mcp_servers?: string; codemode?: string };
	skills: ReadonlyMap<string, Skill>;
}

export interface PreparedPrompt {
	customPrompt: string;
	sections: Record<string, string>;
}
