import type { Skill } from "../skills/types.ts";

export interface SystemPromptModel {
	id: string;
	name: string;
	provider: string;
}

export interface SystemPromptOptions {
	cwd: string;
	model?: SystemPromptModel;
	customPrompt?: string;
	selectedTools: string[];
	hiddenTools: string[];
	toolGuidelines: Record<string, string[]>;
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
	skills: Skill[];
}
