import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { CONFIG_DEFINITIONS, loadMergedConfig } from "../../workspace/config/loader.ts";
import type { SubagentConfig } from "./types.ts";

type RawSubagentConfig = {
	default_model: string | null;
	default_thinking_level: ModelThinkingLevel | null;
	max_concurrency: number;
	timeout_seconds: number;
};

export async function loadSubagentConfig(): Promise<SubagentConfig> {
	const raw = await loadMergedConfig<RawSubagentConfig>(CONFIG_DEFINITIONS.subagent);
	return {
		...(raw.default_model === null ? {} : { defaultModel: raw.default_model.trim() }),
		...(raw.default_thinking_level === null ? {} : { defaultThinkingLevel: raw.default_thinking_level }),
		maxConcurrency: raw.max_concurrency,
		timeoutSeconds: raw.timeout_seconds,
	};
}
