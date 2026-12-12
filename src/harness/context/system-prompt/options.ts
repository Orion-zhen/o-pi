import type { Skill } from "../skills/types.ts";

export interface SystemPromptOptions {
	cwd: string;
	customPrompt?: string;
	selectedTools: string[];
	hiddenTools: string[];
	toolGuidelines: Record<string, string[]>;
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
	skills: Skill[];
}

export interface PreparedPrompt extends SystemPromptOptions {
	customPrompt: string;
	sections: Record<string, string> & { cwd: string };
}
