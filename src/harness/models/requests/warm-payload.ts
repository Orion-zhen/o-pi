import type { Api, Model, ModelsSimpleStreamOptions, SamplingParams } from "@earendil-works/pi-ai";
import { configObject } from "../config/document.ts";
import { modelOptions, type ProviderConfig } from "../config/schema.ts";

type PayloadHook = NonNullable<ModelsSimpleStreamOptions["onPayload"]>;

// OpenAI 适配器最后合并采样参数。保温时先移除其中的上限，让适配器自行确定最小预算。
export function warmSamplingParams({ max_tokens, max_completion_tokens, max_output_tokens, ...rest }: SamplingParams) { return rest; }

export function warmModel(model: Model<Api>): Model<Api> {
	const levels = model.samplingParamsByThinkingLevel;
	return { ...model, ...(model.samplingParams && { samplingParams: warmSamplingParams(model.samplingParams) }),
		...(levels && { samplingParamsByThinkingLevel: Object.fromEntries(Object.entries(levels).map(([level, params]) => [level, warmSamplingParams(params)])) }) };
}

// 字段名是 onPayload 看到的适配器参数，不一定是最终 HTTP 字段名。
function budgetField(api: Api, body: Record<string, unknown>): [field: string, parent?: string] | undefined {
	switch (api) {
		case "openai-completions": return ["max_tokens" in body ? "max_tokens" : "max_completion_tokens"];
		case "openai-responses": case "azure-openai-responses": case "openai-codex-responses": return ["max_output_tokens"];
		case "anthropic-messages": return ["max_tokens"];
		case "mistral-conversations": return ["maxTokens"];
		case "bedrock-converse-stream": return ["maxTokens", "inferenceConfig"];
		case "google-generative-ai": case "google-vertex": return ["maxOutputTokens", "config"];
		case "google-interactions": return ["max_output_tokens", "generation_config"];
		case "pi-messages": return ["maxTokens", "options"];
	}
}

/** 只保留 pi-ai 为保温请求实际生成的预算，不把普通聊天的输出上限用于后台请求。 */
export function warmPayload(transform: PayloadHook | undefined, provider: ProviderConfig | undefined, skip: (reason: string) => never): PayloadHook {
	return async (raw, model) => {
		const field = configObject(raw) && budgetField(model.api, raw);
		if (!field) return skip("cache warming output limit unavailable");
		const [key, parent] = field;
		const source = parent ? raw[parent] : raw;
		const limit = configObject(source) && source[key];
		if (typeof limit !== "number" || !(limit > 0)) return skip("cache warming output limit unavailable");
		const dropped = parent ?? key;
		if (provider && (provider.dropParams?.includes(dropped) || modelOptions(provider, model.id).dropParams?.includes(dropped))) {
			return skip("cache warming output limit disabled by dropParams");
		}
		const result = await transform?.(raw, model) ?? raw;
		if (!configObject(result)) return skip("cache warming output limit unavailable");
		if (parent) {
			const container = result[parent];
			if (!configObject(container)) return skip("cache warming output limit unavailable");
			return { ...result, [parent]: { ...container, [key]: limit } };
		}
		const bounded = { ...result, [key]: limit };
		if (model.api === "openai-completions") delete bounded[key === "max_tokens" ? "max_completion_tokens" : "max_tokens"];
		return bounded;
	};
}
