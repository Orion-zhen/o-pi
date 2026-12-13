import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ModelPreferences } from "../config/preferences.ts";
import { milliseconds } from "../../platform/time.ts";

export function modelRequestOptions(preferences: ModelPreferences, options: SimpleStreamOptions = {}): SimpleStreamOptions {
	const { retry: { provider }, transport, thinking_budgets, http_idle_timeout_seconds, websocket_connect_timeout_seconds } = preferences;
	const timeoutMs = provider?.timeout_seconds !== undefined ? milliseconds(provider.timeout_seconds)
		: http_idle_timeout_seconds === 0 ? 2147483647 : milliseconds(http_idle_timeout_seconds);
	return {
		...options, timeoutMs: options.timeoutMs ?? timeoutMs,
		...(websocket_connect_timeout_seconds !== undefined && { websocketConnectTimeoutMs: options.websocketConnectTimeoutMs ?? milliseconds(websocket_connect_timeout_seconds) }),
		...(provider?.max_retries !== undefined && { maxRetries: options.maxRetries ?? provider.max_retries }),
		...(provider?.max_retry_delay_seconds !== undefined && { maxRetryDelayMs: options.maxRetryDelayMs ?? milliseconds(provider.max_retry_delay_seconds) }),
		...(thinking_budgets && { thinkingBudgets: thinking_budgets }), ...(transport && { transport }),
	};
}
