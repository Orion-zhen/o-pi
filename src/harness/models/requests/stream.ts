import { getOpenCodeSessionHeaders, lazyStream, ModelsError, normalizeContext, type Api, type Context, type Model,
	type Models, type ModelsSimpleStreamOptions, type ProviderHeaders } from "@earendil-works/pi-ai";

import { resolveHeadersOrThrow } from "../../workspace/config/resolve-value.ts";
import { applyRequestOptions } from "./payload.ts";
import { warmModel, warmPayload, warmSamplingParams } from "./warm-payload.ts";
import type { ProviderConfig } from "../config/schema.ts";

export type SessionStream = (...args: [...Parameters<Models["streamSimple"]>, skipWarm?: (reason: string) => never]) => ReturnType<Models["streamSimple"]>;

function mergeHeaders(...sources: (ProviderHeaders | undefined)[]) {
	const entries = new Map<string, [string, string | null]>();
	for (const source of sources) for (const [name, value] of Object.entries(source ?? {})) entries.set(name.toLowerCase(), [name, value]);
	return entries.size ? Object.fromEntries(entries.values()) : undefined;
}

/** 模型已选定。沿用该目录的凭据解析，在最终请求头就绪后才交给协议实现。 */
export function streamSessionModel(models: Pick<Models, "getProvider" | "getAuth">, model: Model<Api>, context: Context, options: ModelsSimpleStreamOptions = {}, skipWarm?: (reason: string) => never, providerConfig?: ProviderConfig) {
	const transcript = normalizeContext(context);
	return lazyStream(model, async () => {
		const provider = models.getProvider(model.provider);
		if (!provider) throw new ModelsError("provider", `Unknown provider: ${model.provider}`);
		const resolution = await models.getAuth(model, {
			...(options.apiKey !== undefined && { apiKey: options.apiKey }), ...(options.env && { env: options.env }), ...(options.signal && { signal: options.signal }),
		});
		if (!resolution) throw new ModelsError("auth", `Provider is not configured: ${model.provider}`);
		const { auth } = resolution;
		const { transformHeaders, ...raw } = options;
		const onPayload: ModelsSimpleStreamOptions["onPayload"] = providerConfig ? async (source, target) => {
			const payload = await raw.onPayload?.(source, target) ?? source;
			return applyRequestOptions(payload, target, providerConfig) ?? payload;
		} : raw.onPayload;
		const target = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model;
		const env = { ...resolution.env, ...options.env };
		const modelHeaders = providerConfig && resolveHeadersOrThrow({ ...providerConfig.modelOverrides?.[model.id]?.headers,
			...providerConfig.models?.find(entry => entry.id === model.id)?.headers }, `model "${model.provider}/${model.id}"`, env);
		const merged = mergeHeaders(getOpenCodeSessionHeaders(target, options.sessionId), auth.headers, modelHeaders, options.headers);
		const headers = transformHeaders ? await transformHeaders(merged ?? {}) : merged;
		const apiKey = options.apiKey ?? auth.apiKey;
		options.signal?.throwIfAborted();
		return provider.streamSimple(skipWarm ? warmModel(target) : target, transcript, { ...raw, ...(onPayload && { onPayload }),
			...(skipWarm && { onPayload: warmPayload(onPayload, providerConfig, skipWarm), ...(raw.samplingParams && { samplingParams: warmSamplingParams(raw.samplingParams) }) }),
			...(apiKey !== undefined && { apiKey }), ...(headers && { headers }),
			...((resolution.env || options.env) && { env }) });
	}, undefined, options.signal);
}
