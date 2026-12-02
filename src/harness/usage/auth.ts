import type { AuthResult } from "@earendil-works/pi-ai";
import { isRecord } from "../config/values.ts";
import { UsageRequestError, type UsageProviderId } from "./types.ts";

export interface UsageContext {
	modelRegistry: { getProviderAuth(provider: string): Promise<AuthResult | undefined> };
	signal: AbortSignal | undefined;
}

export async function getUsageHeaders(context: UsageContext, id: UsageProviderId): Promise<Record<string, string> | undefined> {
	try {
		const result = await context.modelRegistry.getProviderAuth(id);
		if (!result || (result.source === "OAuth") !== (id !== "deepseek")) return undefined;
		let token = result.auth.apiKey;
		if (id === "kimi-coding") {
			const header = result.auth.headers?.Authorization;
			token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
		}
		if (typeof token !== "string" || token.length === 0) throw new Error(`Missing credentials for ${id}`);
		const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
		if (id === "openai-codex") headers["ChatGPT-Account-Id"] = codexAccountId(token);
		if (id === "xai") headers["X-XAI-Token-Auth"] = "xai-grok-cli";
		return headers;
	} catch {
		throw new UsageRequestError("auth");
	}
}

function codexAccountId(token: string): string {
	const parts = token.split(".");
	const payloadPart = parts[1];
	if (parts.length !== 3 || payloadPart === undefined) throw new Error("Invalid Codex OAuth token");
	const payload: unknown = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
	const auth = isRecord(payload) ? payload["https://api.openai.com/auth"] : undefined;
	const accountId = isRecord(auth) ? auth.chatgpt_account_id : undefined;
	if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(accountId)) throw new Error("Invalid Codex account ID");
	return accountId;
}
