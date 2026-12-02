import type { AuthResult } from "@earendil-works/pi-ai";
import usageExtension from "../../../src/harness/extensions/usage.ts";
import { registerExtension } from "../../helpers/extension.ts";
import type { UsageContext } from "../../../src/harness/usage/auth.ts";

const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "account-123" } };
export const codexAuth = { source: "OAuth", auth: { apiKey: `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature` } };

export function usageCommand(present?: Parameters<typeof usageExtension>[1]) {
	const command = registerExtension(pi => usageExtension(pi, present)).commands.get("usage");
	if (!command) throw new Error("未注册 /usage");
	return command;
}

export function usageContext(credentials: Record<string, AuthResult>, signal?: AbortSignal): UsageContext {
	return { signal, modelRegistry: { getProviderAuth: async id => credentials[id] } };
}
