import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { Type, type Static } from "typebox";

import {
	ModelCostSchema,
	ModelInputLimitsSchema,
	ModelInputModalitySchema,
	ModelPromptCacheSchema,
	ModelThinkingLevelSchema,
	PartialModelCostSchema,
	ProviderCompatSchema,
	SystemOneCompatSchema,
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

const sharedFields = {
	name: Type.Optional(Type.String({ minLength: 1, description: "Display name, also matched by model patterns." })),
	inputLimits: Type.Optional(ModelInputLimitsSchema),
	headers: Type.Optional(HeadersSchema),
};
const definitionFields = {
	id: Type.String({ minLength: 1, description: "Model ID sent to the API." }),
	baseUrl: Type.Optional(Type.String({ minLength: 1, description: "Overrides the provider baseUrl." })),
	...sharedFields,
	input: Type.Optional(Type.Array(ModelInputModalitySchema, { default: ["text"] })),
	cost: Type.Optional(ModelCostSchema),
};
const overrideFields = {
	...sharedFields,
	input: Type.Optional(Type.Array(ModelInputModalitySchema)),
	cost: Type.Optional(PartialModelCostSchema),
};
const chatFields = {
	defaultThinkingLevel: Type.Optional(ModelThinkingLevelSchema),
	dropParams: Type.Optional(Type.Array(Type.String())),
	thinkingLevelMap: Type.Optional(ThinkingLevelMapSchema),
	promptCache: Type.Optional(ModelPromptCacheSchema),
	samplingParams: Type.Optional(SamplingParamsFieldSchema),
	samplingParamsByThinkingLevel: Type.Optional(SamplingParamsByThinkingLevelSchema),
	compat: Type.Optional(ProviderCompatSchema),
};

const reasoning = { description: "Whether the model supports thinking." };
const contextWindow = { exclusiveMinimum: 0, description: "Context window in tokens." };
const maxTokens = { exclusiveMinimum: 0, description: "Maximum output tokens." };

const nonChatApi = Type.Optional(Type.String({
	minLength: 1, description: "Required unless replacing a model of the same type and ID.",
}));
function imageOutput(defaultValue?: string[]) {
	return Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), {
		contains: Type.Literal("image"), description: "Output modalities. Must include image.",
		...(defaultValue && { default: defaultValue }),
	});
}

const ChatModelDefinitionSchema = Type.Object({
	type: Type.Optional(Type.Literal("chat", { default: "chat" })),
	...definitionFields,
	api: Type.Optional(Type.String({ minLength: 1, description: "Overrides the provider api." })),
	...chatFields,
	reasoning: Type.Optional(Type.Boolean({ ...reasoning, default: false })),
	contextWindow: Type.Optional(Type.Number({ ...contextWindow, default: 128000 })),
	maxTokens: Type.Optional(Type.Number({ ...maxTokens, default: 16384 })),
});

const ImageModelDefinitionSchema = Type.Object({
	type: Type.Literal("image"),
	...definitionFields,
	api: nonChatApi,
	output: Type.Optional(imageOutput(["image"])),
});
const ClassifierModelDefinitionSchema = Type.Object({
	type: Type.Literal("classifier"),
	...definitionFields,
	api: nonChatApi,
	contextWindow: Type.Number(contextWindow),
	compat: Type.Optional(SystemOneCompatSchema),
});
const ModelDefinitionSchema = Type.Union([ChatModelDefinitionSchema, ImageModelDefinitionSchema, ClassifierModelDefinitionSchema]);
export type ModelDefinition = Static<typeof ModelDefinitionSchema>;

const ImageModelOverrideSchema = Type.Object({ ...overrideFields, output: Type.Optional(imageOutput()) });
const ClassifierModelOverrideSchema = Type.Object({
	...overrideFields,
	contextWindow: Type.Optional(Type.Number(contextWindow)),
	compat: Type.Optional(SystemOneCompatSchema),
});
const ModelOverrideSchema = Type.Object({
	...overrideFields,
	...chatFields,
	reasoning: Type.Optional(Type.Boolean(reasoning)),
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
				'API for the provider\'s chat models, such as "openai-completions", "openai-responses", "anthropic-messages", or "google-generative-ai".',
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
	imageModelOverrides: Type.Optional(Type.Record(Type.String(), ImageModelOverrideSchema)),
	classifierModelOverrides: Type.Optional(Type.Record(Type.String(), ClassifierModelOverrideSchema)),
}, { dependentRequired: { oauth: ["baseUrl"] } });

export const modelsConfigSchema = Type.Object({
	$schema: Type.Optional(Type.String()),
	providers: Type.Record(Type.String(), ProviderConfigSchema),
});

export type ProviderConfig = Static<typeof ProviderConfigSchema> & ({ oauth?: never } | { baseUrl: string });
export type ModelsConfig = Omit<Static<typeof modelsConfigSchema>, "providers"> & { providers: Record<string, ProviderConfig> };
