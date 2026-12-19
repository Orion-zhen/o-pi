import type { AuthResult } from "@earendil-works/pi-ai";
import { UsageRequestError, type UsageProviderId } from "./types.ts";

export interface UsageContext {
	models: { getAuth(provider: string, options: { signal: AbortSignal }): Promise<AuthResult | undefined> };
	signal: AbortSignal;
}

export interface UsageCredentials {
	id: UsageProviderId;
	auth: "oauth" | "apiKey";
	token?: (auth: AuthResult["auth"]) => string | undefined;
	extraHeaders?: (token: string) => Record<string, string>;
}

export async function getUsageHeaders({ models, signal }: UsageContext, source: UsageCredentials): Promise<Record<string, string> | undefined> {
	try {
		const result = await models.getAuth(source.id, { signal });
		signal.throwIfAborted();
		if (!result || (result.source === "OAuth") !== (source.auth === "oauth")) return undefined;
		const token = source.token ? source.token(result.auth) : result.auth.apiKey;
		if (typeof token !== "string" || token.length === 0) throw new UsageRequestError("auth");
		return { Authorization: `Bearer ${token}`, ...source.extraHeaders?.(token) };
	} catch {
		throw new UsageRequestError(signal.aborted ? "aborted" : "auth");
	}
}
