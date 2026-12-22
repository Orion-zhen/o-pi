import {
	type ProviderCompat,
	ProviderCompatSchema as ProviderCompatJsonSchema,
	type SystemOneCompat,
	SystemOneCompatSchema as SystemOneCompatJsonSchema,
} from "@earendil-works/pi-ai/providers/compat-schema";
import {
	type ModelCost,
	ModelCostSchema as ModelCostJsonSchema,
	type ModelInputLimits,
	ModelInputLimitsSchema as ModelInputLimitsJsonSchema,
	type ModelInputModality,
	ModelInputModalitySchema as ModelInputModalityJsonSchema,
	type ModelPromptCache,
	ModelPromptCacheSchema as ModelPromptCacheJsonSchema,
	type ModelThinkingLevel,
	ModelThinkingLevelSchema as ModelThinkingLevelJsonSchema,
	type ThinkingLevelMap,
	ThinkingLevelMapSchema as ThinkingLevelMapJsonSchema,
} from "@earendil-works/pi-ai/providers/model-schema";
import { Type } from "typebox";

export const ProviderCompatSchema = Type.Unsafe<ProviderCompat>(ProviderCompatJsonSchema);
export const SystemOneCompatSchema = Type.Unsafe<SystemOneCompat>(SystemOneCompatJsonSchema);
export const ModelThinkingLevelSchema = Type.Unsafe<ModelThinkingLevel>(ModelThinkingLevelJsonSchema);
export const ModelCostSchema = Type.Unsafe<ModelCost>(ModelCostJsonSchema);
export const ModelInputLimitsSchema = Type.Unsafe<ModelInputLimits>(ModelInputLimitsJsonSchema);
export const ModelInputModalitySchema = Type.Unsafe<ModelInputModality>(ModelInputModalityJsonSchema);
export const ModelPromptCacheSchema = Type.Unsafe<ModelPromptCache>(ModelPromptCacheJsonSchema);
export const ThinkingLevelMapSchema = Type.Unsafe<ThinkingLevelMap>(ThinkingLevelMapJsonSchema);

const { required: _required, ...partialCost } = ModelCostJsonSchema;
export const PartialModelCostSchema = Type.Unsafe<Partial<ModelCost>>(partialCost);
