import { isRecord } from "../../../platform/record.ts";
import { getUsageHeaders, type UsageContext } from "../auth.ts";
import { displayString, epochDate, invalidResponse, MAX_LABEL_LENGTH, optionalRecord, providerItems, requiredNumber, requiredPositiveNumber, requireRecord, windowLabel } from "../fields.ts";
import { requestJson } from "../request.ts";
import { UsageRequestError, type PlanUsage, type UsageDetail, type UsageResetCredit, type UsageResetCredits, type UsageResetOutcome, type UsageResetRequest, type UsageWindow } from "../types.ts";
import { planUsage, usageWindow } from "../windows.ts";

export const codex = {
	id: "openai-codex", name: "Codex", auth: "oauth", url: "https://chatgpt.com/backend-api/wham/usage",
	supplementUrl: "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits", parse: parseUsage,
	extraHeaders: (token: string) => ({ "ChatGPT-Account-Id": accountId(token) }),
} as const;
const MAX_RESET_CREDITS = 50;

function accountId(token: string): string {
	const parts = token.split(".");
	const payloadPart = parts[1];
	if (parts.length !== 3 || payloadPart === undefined) throw new UsageRequestError("auth");
	const payload: unknown = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
	const auth = isRecord(payload) ? payload["https://api.openai.com/auth"] : undefined;
	const id = isRecord(auth) ? auth.chatgpt_account_id : undefined;
	if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(id)) throw new UsageRequestError("auth");
	return id;
}

function parseUsage(usage: Record<string, unknown>, reset: Record<string, unknown> | undefined): PlanUsage & { resetCredits: UsageResetCredits | undefined } {
	const windows = rateLimitWindows(usage.rate_limit, "Plan quota");
	for (const value of providerItems(usage.additional_rate_limits)) {
		const entry = requireRecord(value);
		const limitName = displayString(entry.limit_name, MAX_LABEL_LENGTH) ?? invalidResponse();
		windows.push(...rateLimitWindows(entry.rate_limit, `${limitName} quota`));
	}
	const details: UsageDetail[] = [];
	const credits = optionalRecord(usage.credits);
	if (credits !== undefined) {
		if (typeof credits.unlimited !== "boolean" || typeof credits.has_credits !== "boolean") invalidResponse();
		const balance = credits.unlimited ? "unlimited" : displayString(credits.balance, 200);
		const availability = credits.has_credits ? "available" : "unavailable";
		details.push({ label: "Account credits", value: balance === undefined ? availability : `${balance} · ${availability}` });
	}
	const summary = optionalRecord(usage.rate_limit_reset_credits);
	const summaryCount = summary === undefined ? undefined : safeCount(summary.available_count) ?? invalidResponse();
	const plan = displayString(usage.plan_type, MAX_LABEL_LENGTH);
	if (!plan && !windows.length && !details.length && !summary) invalidResponse();
	return { ...planUsage(windows, details, plan), resetCredits: parseResetCredits(reset, summaryCount) };
}

function rateLimitWindows(value: unknown, sectionLabel: string): UsageWindow[] {
	const limit = optionalRecord(value);
	if (!limit) return [];
	const windows: UsageWindow[] = [];
	for (const raw of [limit.primary_window, limit.secondary_window]) {
		const window = optionalRecord(raw);
		if (!window) continue;
		const minutes = requiredPositiveNumber(window.limit_window_seconds) / 60;
		const reset = epochDate(requiredNumber(window.reset_at) * 1000);
		const meter = { usedPercent: requiredNumber(window.used_percent) };
		windows.push({ ...usageWindow(windowLabel(minutes), minutes, meter, reset), sectionLabel });
	}
	return windows;
}

function safeCount(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function parseResetCredits(payload: Record<string, unknown> | undefined, summaryCount: number | undefined): UsageResetCredits | undefined {
	const availableCount = safeCount(payload?.available_count) ?? summaryCount;
	if (availableCount === undefined) return undefined;
	if (!Array.isArray(payload?.credits)) return { availableCount, credits: undefined };
	const credits: UsageResetCredit[] = [];
	for (const value of payload.credits.slice(0, MAX_RESET_CREDITS)) {
		const credit = parseResetCredit(value);
		if (credit !== undefined) credits.push(credit);
	}
	return { availableCount, credits };
}

function parseResetCredit(credit: unknown): UsageResetCredit | undefined {
	if (!isRecord(credit)) return undefined;
	const status = displayString(credit.status, MAX_LABEL_LENGTH);
	const grantedAt = safeDateString(credit.granted_at);
	if (status === undefined || grantedAt === undefined) return undefined;
	const expiresAt = safeDateString(credit.expires_at);
	if (credit.expires_at != null && expiresAt === undefined) return undefined;
	return {
		id: typeof credit.id === "string" && credit.id.length > 0 && credit.id.length <= 4096 ? credit.id : undefined,
		status, grantedAt, expiresAt,
	};
}

function safeDateString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const date = new Date(value);
	return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export async function consumeCodexResetCredit(context: UsageContext, request: UsageResetRequest): Promise<UsageResetOutcome> {
	const headers = await getUsageHeaders(context, codex);
	if (headers === undefined) throw new UsageRequestError("auth");
	const { code } = await requestJson(`${codex.supplementUrl}/consume`, { headers, signal: context.signal }, {
		body: { credit_id: request.creditId, redeem_request_id: request.requestId },
	});
	if (code !== "reset" && code !== "nothing_to_reset" && code !== "no_credit" && code !== "already_redeemed") invalidResponse();
	return code;
}
