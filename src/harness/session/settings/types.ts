import type { QueueMode } from "@earendil-works/pi-agent-core";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { CacheWarmingMode } from "../../models/requests/cache-warming-mode.ts";

type Tokens = { reserve_tokens: number; keep_recent_tokens: number };

export interface SessionPreferences {
	steering_mode: QueueMode;
	follow_up_mode: QueueMode;
	cache_warming: CacheWarmingMode;
	compaction: Tokens & {
		enabled: boolean;
		model: string | null;
		thinking_level: ModelThinkingLevel | null;
		model_overrides: Record<string, Partial<Tokens>>;
	};
	branch_summary: { reserve_tokens: number };
	images: { auto_resize: boolean; block_images: boolean };
}

export interface ResourcePreferences {
	default_project_trust: "always" | "never" | "ask";
	skills: string[];
	enable_skill_commands: boolean;
	prompts: string[];
}

type Reminder = { enabled: boolean; silent: boolean };
export interface Notices {
	pi_sdk_update: boolean;
	resources: boolean;
	mcp: boolean;
	models: boolean;
	telemetry: boolean;
	cache_misses: boolean;
	cache_warming: boolean;
	compaction_costs: boolean;
	thresholds: {
		cache_miss_noise_tokens: number;
		cache_miss_tokens: number;
		cache_miss_cost_usd: number;
		cache_idle_seconds: number;
		display_cost_usd: number;
	};
	approval: Reminder;
	completed: Reminder;
}
