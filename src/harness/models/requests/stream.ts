import type { Api, Context, Model, Models, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { applyRequestOptions } from "./payload.ts";
import { warmModel, warmPayload, warmSamplingParams } from "./warm-payload.ts";
import type { ProviderConfig } from "../config/schema.ts";

export type SessionStream = (...args: [...Parameters<Models["streamSimple"]>, skipWarm?: (reason: string) => never]) => ReturnType<Models["streamSimple"]>;

export function streamSessionModel(models: Models, model: Model<Api>, context: Context, options: ModelsSimpleStreamOptions = {}, skipWarm?: (reason: string) => never, config?: ProviderConfig) {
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
