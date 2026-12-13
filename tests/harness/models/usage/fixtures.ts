import type { AuthResult } from "@earendil-works/pi-ai";
import type { UsageContext } from "../../../../src/harness/models/usage/auth.ts";

const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "account-123" } };
export const codexAuth = { source: "OAuth", auth: { apiKey: `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature` } };

export function usageContext(credentials: Record<string, AuthResult>, signal?: AbortSignal): UsageContext {
	return { signal, modelRegistry: { getProviderAuth: async id => credentials[id] } };
}
