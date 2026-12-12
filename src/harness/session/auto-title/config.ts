import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { CONFIG_DEFINITIONS, loadMergedConfig } from "../../workspace/config/loader.ts";

export interface AutoTitleConfig {
	enabled: boolean;
	model: string | null;
	thinking_level: ModelThinkingLevel;
	max_messages: number;
	system_prompt: string;
}

export function loadAutoTitleConfig(): Promise<AutoTitleConfig> {
	return loadMergedConfig(CONFIG_DEFINITIONS.autoTitle);
}
