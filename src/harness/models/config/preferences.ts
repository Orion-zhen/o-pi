import type { ModelThinkingLevel, ThinkingBudgets, Transport } from "@earendil-works/pi-ai";

export interface ModelPreferences {
	default_provider: string | null;
	default_model: string | null;
	default_thinking_level: ModelThinkingLevel;
	enabled_models: string[];
	thinking_budgets?: ThinkingBudgets;
	transport?: Transport;
	retry: {
		enabled: boolean;
		max_retries: number;
		base_delay_seconds: number;
		max_agent_delay_seconds?: number;
		provider?: { timeout_seconds?: number; max_retries?: number; max_retry_delay_seconds?: number };
	};
	http_idle_timeout_seconds: number;
	websocket_connect_timeout_seconds?: number;
}
