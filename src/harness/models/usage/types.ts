export type UsageProviderId = "anthropic" | "openai-codex" | "kimi-coding" | "xai" | "minimax" | "minimax-cn" | "opencode-go" | "deepseek";

export interface UsageWindow {
	label: string;
	sectionLabel?: string;
	usedPercent: number | undefined;
	windowDurationMins: number | undefined;
	resetsAt: string | undefined;
}

export interface UsageDetail {
	label: string;
	value: string;
}

export interface UsageResetCredit {
	id: string | undefined;
	status: string;
	grantedAt: string;
	expiresAt: string | undefined;
}

export interface UsageResetCredits {
	availableCount: number;
	credits: UsageResetCredit[] | undefined;
}

export interface UsageBalance {
	currency: "CNY" | "USD";
	total: string;
	granted: string;
	toppedUp: string;
}

export interface PlanUsage {
	kind: "plan";
	plan: string | undefined;
	windows: UsageWindow[];
	details: UsageDetail[];
}

export interface BalanceUsage {
	kind: "balance";
	isAvailable: boolean;
	balances: UsageBalance[];
}

export type ProviderUsage = { name: string } & (
	| (PlanUsage & { id: Exclude<UsageProviderId, "deepseek" | "openai-codex">; resetCredits?: never })
	| (PlanUsage & { id: "openai-codex"; resetCredits: UsageResetCredits | undefined })
	| (BalanceUsage & { id: "deepseek" })
	| { id: UsageProviderId; kind: "error"; error: UsageProviderError }
);

export type UsageProviderError =
	| { code: "http"; httpStatus: number }
	| { code: "auth" | "timeout" | "response_too_large" | "invalid_response" | "request_failed" };

export interface UsageSnapshot {
	generatedAt: string;
	timeZone: string;
	providers: ProviderUsage[];
}

export type UsageResetOutcome = "reset" | "nothing_to_reset" | "no_credit" | "already_redeemed";

export interface UsageResetRequest {
	creditId: string;
	requestId: string;
}

export type UsageRequestErrorCode = "auth" | "busy" | "aborted" | "timeout" | "response_too_large" | "invalid_response" | "request_failed";

/** 用量操作只保留稳定错误码，不携带响应正文或凭据。 */
export class UsageRequestError extends Error {
	constructor(readonly code: UsageRequestErrorCode) {
		super(code);
		this.name = "UsageRequestError";
	}
}
