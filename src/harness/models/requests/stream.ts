import { clampThinkingLevel, getOpenCodeSessionHeaders, mergeHeaders, type Api, type Context, type Model, type Models, type ModelsSimpleStreamOptions, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { applyRequestOptions } from "./payload.ts";
import { warmModel, warmPayload, warmSamplingParams } from "./warm-payload.ts";
import type { ChatOptions } from "../catalog/configured.ts";

export type SessionStream = (...args: [...Parameters<Models["streamSimple"]>, skipWarm?: (reason: string) => never]) => ReturnType<Models["streamSimple"]>;

export function backgroundRequestOptions(model: Model<Api>, sessionId: string, level: ModelThinkingLevel, signal: AbortSignal): ModelsSimpleStreamOptions {
	const reasoning = clampThinkingLevel(model, level);
	// 审批和标题仅沿用 OpenCode 路由头，不共享主对话的续写状态。显式配置的请求头优先。
	const routing = getOpenCodeSessionHeaders(model, sessionId);
	return {
		signal, maxRetries: 0, ...(reasoning === "off" ? {} : { reasoning }),
		...(routing && { transformHeaders: headers => mergeHeaders(routing, headers) ?? headers }),
	};
}

export function streamSessionModel(models: Models, model: Model<Api>, context: Context, options: ModelsSimpleStreamOptions = {}, skipWarm?: (reason: string) => never, config?: ChatOptions) {
	const onPayload: ModelsSimpleStreamOptions["onPayload"] = config ? async (source, target) => {
		const payload = await options.onPayload?.(source, target) ?? source;
		return applyRequestOptions(payload, target, config) ?? payload;
	} : options.onPayload;
	if (!skipWarm) return models.streamSimple(model, context, onPayload ? { ...options, onPayload } : options);
	return models.streamSimple(warmModel(model), context, {
		...options, onPayload: warmPayload(onPayload, config, skipWarm),
		...(options.samplingParams && { samplingParams: warmSamplingParams(options.samplingParams) }),
	});
}
