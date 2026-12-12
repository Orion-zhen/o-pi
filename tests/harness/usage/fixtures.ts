import type { AuthResult } from "@earendil-works/pi-ai";
import { usageCommand as createCommand } from "../../../src/harness/bindings/usage.ts";
import { UsageService } from "../../../src/harness/usage/service.ts";
import type { UsageContext } from "../../../src/harness/usage/auth.ts";

const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "account-123" } };
export const codexAuth = { source: "OAuth", auth: { apiKey: `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature` } };

export function usageCommand(show: (result: import("../../../src/harness/usage/types.ts").UsageSnapshot | "aborted") => void) {
	return createCommand(new UsageService(), (_, result) => show(result)).handler;
}

export function usageContext(credentials: Record<string, AuthResult>, signal?: AbortSignal): UsageContext {
	return { signal, modelRegistry: { getProviderAuth: async id => credentials[id] } };
}
