import { getUsageHeaders, type UsageContext, type UsageCredentials } from "./auth.ts";
import { anthropic } from "./providers/anthropic.ts";
import { codex } from "./providers/codex.ts";
import { deepseek } from "./providers/deepseek.ts";
import { kimi } from "./providers/kimi.ts";
import { minimax, minimaxCn } from "./providers/minimax.ts";
import { opencodeGo } from "./providers/opencode-go.ts";
import { xai } from "./providers/xai.ts";
import { requestJson, requestOptionalJson, UsageHttpError } from "./request.ts";
import { UsageRequestError, type BalanceUsage, type PlanUsage, type UsageProviderError, type UsageProviderId, type UsageSnapshot } from "./types.ts";

interface UsageSource<Id extends UsageProviderId, Data> extends UsageCredentials {
	id: Id;
	name: string;
	url: string;
	supplementUrl?: string;
	parse: (main: Record<string, unknown>, supplement: Record<string, unknown> | undefined) => Data;
}

/** 并发查询已配置的服务商，单家失败不影响其余结果。 */
export async function collectUsageSnapshot(context: UsageContext): Promise<UsageSnapshot> {
	const generatedAt = new Date().toISOString();
	async function collect<Id extends UsageProviderId, Data extends PlanUsage | BalanceUsage>(source: UsageSource<Id, Data>) {
		const { id, name, url, supplementUrl } = source;
		try {
			const headers = await getUsageHeaders(context, source);
			if (headers === undefined) return undefined;
			const request = { headers, signal: context.signal };
			const [main, supplement] = await Promise.all([
				requestJson(url, request),
				supplementUrl === undefined ? undefined : requestOptionalJson(supplementUrl, request),
			]);
			return { id, name, ...source.parse(main, supplement) };
		} catch (error) {
			if (error instanceof UsageRequestError && error.code === "aborted") throw error;
			return { id, name, kind: "error" as const, error: toProviderError(error) };
		}
	}
	const providers = await Promise.all([
		collect(anthropic), collect(codex), collect(kimi), collect(xai),
		collect(minimax), collect(minimaxCn), collect(opencodeGo), collect(deepseek),
	]);
	return {
		generatedAt, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		providers: providers.filter(provider => provider !== undefined),
	};
}

function toProviderError(error: unknown): UsageProviderError {
	if (error instanceof UsageHttpError) return { code: "http", httpStatus: error.status };
	if (error instanceof UsageRequestError) {
		const { code } = error;
		if (code === "auth" || code === "timeout" || code === "response_too_large" || code === "invalid_response") return { code };
	}
	return { code: "request_failed" };
}
