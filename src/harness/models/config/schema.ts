import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { Type, type Static } from "typebox";

import {
	ModelCostSchema,
	ModelInputLimitsSchema,
	ModelInputModalitySchema,
	ModelPromptCacheSchema,
	PartialModelCostSchema,
	ProviderCompatSchema,
	ThinkingLevelMapSchema,
} from "./pi-ai-schemas.ts";

const SamplingParamsByThinkingLevelSchema = Type.Partial(
	Type.Record(Type.Enum(MODEL_THINKING_LEVELS), Type.Record(Type.String(), Type.Unknown())),
	{ description: "samplingParams per thinking level, merged over samplingParams." },
);
const SamplingParamsFieldSchema = Type.Record(Type.String(), Type.Unknown(), {
	description: "Fields merged into every request body. Applies only to OpenAI-compatible APIs.",
});
const HeadersSchema = Type.Record(Type.String(), Type.String(), {
	description: "Request headers. Values resolve like apiKey.",
});

const modelFields = {
	defaultThinkingLevel: Type.Optional(Type.Enum(MODEL_THINKING_LEVELS)),
	dropParams: Type.Optional(Type.Array(Type.String())),
	name: Type.Optional(Type.String({ minLength: 1, description: "Display name, also matched by model patterns." })),
	thinkingLevelMap: Type.Optional(ThinkingLevelMapSchema),
	inputLimits: Type.Optional(ModelInputLimitsSchema),
	promptCache: Type.Optional(ModelPromptCacheSchema),
	samplingParams: Type.Optional(SamplingParamsFieldSchema),
	samplingParamsByThinkingLevel: Type.Optional(SamplingParamsByThinkingLevelSchema),
	headers: Type.Optional(HeadersSchema),
	compat: Type.Optional(ProviderCompatSchema),
};

const reasoning = { description: "Whether the model supports thinking." };
const contextWindow = { exclusiveMinimum: 0, description: "Context window in tokens." };
const maxTokens = { exclusiveMinimum: 0, description: "Maximum output tokens." };

const ModelDefinitionSchema = Type.Object({
	id: Type.String({ minLength: 1, description: "Model ID sent to the API." }),
	api: Type.Optional(Type.String({ minLength: 1, description: "Overrides the provider api." })),
	baseUrl: Type.Optional(Type.String({ minLength: 1, description: "Overrides the provider baseUrl." })),
	...modelFields,
	reasoning: Type.Optional(Type.Boolean({ ...reasoning, default: false })),
	input: Type.Optional(Type.Array(ModelInputModalitySchema, { default: ["text"] })),
	cost: Type.Optional(ModelCostSchema),
	contextWindow: Type.Optional(Type.Number({ ...contextWindow, default: 128000 })),
	maxTokens: Type.Optional(Type.Number({ ...maxTokens, default: 16384 })),
});

// 覆盖层只应用用户给出的字段，允许单独覆盖某项费率。
const ModelOverrideSchema = Type.Object({
	...modelFields,
	reasoning: Type.Optional(Type.Boolean(reasoning)),
	input: Type.Optional(Type.Array(ModelInputModalitySchema)),
	cost: Type.Optional(PartialModelCostSchema),
	contextWindow: Type.Optional(Type.Number(contextWindow)),
	maxTokens: Type.Optional(Type.Number(maxTokens)),
});

const ProviderConfigSchema = Type.Object({
	dropParams: Type.Optional(Type.Array(Type.String())),
	extraBody: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
	name: Type.Optional(Type.String({ minLength: 1, description: "Display name." })),
	baseUrl: Type.Optional(
		Type.String({ minLength: 1, description: "API base URL. Also applies to the provider's built-in models." }),
	),
	apiKey: Type.Optional(
		Type.String({
			minLength: 1,
			description: 'Literal key, "$NAME" environment interpolation, or "!command" output.',
		}),
	),
	api: Type.Optional(
		Type.String({
			minLength: 1,
			description:
				'API for the provider\'s models, such as "openai-completions", "openai-responses", "anthropic-messages", or "google-generative-ai".',
		}),
	),
	oauth: Type.Optional(Type.Literal("radius", { description: "OAuth login flow. Requires baseUrl." })),
	headers: Type.Optional(HeadersSchema),
	compat: Type.Optional(ProviderCompatSchema),
	authHeader: Type.Optional(
		Type.Boolean({ default: false, description: "Whether to send the resolved API key as Authorization: Bearer." }),
	),
	models: Type.Optional(Type.Array(ModelDefinitionSchema)),
	modelOverrides: Type.Optional(Type.Record(Type.String(), ModelOverrideSchema)),
}, { dependentRequired: { oauth: ["baseUrl"] } });

export const modelsConfigSchema = Type.Object({
	$schema: Type.Optional(Type.String()),
	providers: Type.Record(Type.String(), ProviderConfigSchema),
});

export type ProviderConfig = Static<typeof ProviderConfigSchema> & ({ oauth?: never } | { baseUrl: string });
export type ModelsConfig = Omit<Static<typeof modelsConfigSchema>, "providers"> & { providers: Record<string, ProviderConfig> };

export function hasPiProviderSettings(config: ProviderConfig): boolean {
	return !!(config.models?.length || config.baseUrl || config.headers || config.compat ||
		(config.modelOverrides && Object.keys(config.modelOverrides).length) ||
		config.apiKey || config.oauth || config.authHeader !== undefined);
}

/** 原生 modelOverrides 是最终用户覆盖层，扩展选项遵循同一顺序。 */
export function modelOptions(provider: ProviderConfig, id: string) {
	const model = provider.models?.find((entry) => entry.id === id);
	const override = provider.modelOverrides?.[id];
	// 配置层只合并明确填写的费率，不使用模型目录为缺失价格补的零。
	const cost = override?.cost ? { ...model?.cost, ...override.cost } : model?.cost;
	return { ...model, ...override, cost };
}
