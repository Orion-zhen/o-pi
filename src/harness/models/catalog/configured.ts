import { type Model, type Api, type AnyModel, isModelType } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { hasPiProviderSettings, type ProviderConfig } from "../config/schema.ts";

type ModelOverride = NonNullable<ProviderConfig["modelOverrides"]>[string];
type ModelDefinition = NonNullable<ProviderConfig["models"]>[number];

function mergeCompat(base: ProviderConfig["compat"], override: ProviderConfig["compat"]): Model<Api>["compat"] {
	if (!override) return base;
	const merged = { ...base, ...override };
	for (const key of ["openRouterRouting", "vercelGatewayRouting", "chatTemplateKwargs", "chatTemplateArgs"] as const) {
		if (base?.[key] && override[key]) Object.assign(merged, { [key]: { ...base[key], ...override[key] } });
	}
	return merged;
}

function mergeInputLimits(base: Model<Api>["inputLimits"], override: ModelOverride["inputLimits"]) {
	if (!override) return base;
	const limits = { ...base, ...override };
	if (override.images) {
		limits.images = { ...base?.images, ...override.images };
		if (override.images.resize) limits.images.resize = { ...base?.images?.resize, ...override.images.resize };
	}
	return limits;
}

function mergeSamplingParamsByThinkingLevel(
	base: Model<Api>["samplingParamsByThinkingLevel"],
	override: Model<Api>["samplingParamsByThinkingLevel"],
): Model<Api>["samplingParamsByThinkingLevel"] {
	if (!override) return base;
	const merged = { ...base };
	for (const level of MODEL_THINKING_LEVELS) {
		const params = override[level];
		if (params) merged[level] = { ...base?.[level], ...params };
	}
	return merged;
}

function applyModelOverride(model: Model<Api>, override: ModelOverride): Model<Api> {
	const compat = mergeCompat(model.compat, override.compat);
	const inputLimits = mergeInputLimits(model.inputLimits, override.inputLimits);
	const sampling = mergeSamplingParamsByThinkingLevel(model.samplingParamsByThinkingLevel, override.samplingParamsByThinkingLevel);
	return {
		...model,
		name: override.name ?? model.name,
		reasoning: override.reasoning ?? model.reasoning,
		input: override.input ?? model.input,
		cost: { ...model.cost, ...override.cost },
		contextWindow: override.contextWindow ?? model.contextWindow,
		maxTokens: override.maxTokens ?? model.maxTokens,
		...(override.thinkingLevelMap && { thinkingLevelMap: { ...model.thinkingLevelMap, ...override.thinkingLevelMap } }),
		...(override.promptCache && { promptCache: { ...model.promptCache, ...override.promptCache } }),
		...(override.samplingParams && { samplingParams: { ...model.samplingParams, ...override.samplingParams } }),
		...(sampling && { samplingParamsByThinkingLevel: sampling }),
		...(inputLimits && { inputLimits }), ...(compat && { compat }),
	};
}

function modelFromJson(
	providerId: string,
	definition: ModelDefinition,
	providerConfig: ProviderConfig,
	defaults: AnyModel | undefined,
): Model<Api> {
	const api = definition.api ?? providerConfig.api ?? defaults?.api;
	if (!api) {
		throw new Error(
			`Provider ${providerId}, model ${definition.id}: no "api" specified. Set at provider or model level.`,
		);
	}
	const baseUrl = definition.baseUrl ?? providerConfig.baseUrl ?? defaults?.baseUrl;
	if (!baseUrl) throw new Error(`Provider ${providerId}: "baseUrl" is required when defining custom models.`);
	const compat = mergeCompat(providerConfig.compat, definition.compat);
	return {
		id: definition.id,
		name: definition.name ?? definition.id,
		api,
		provider: providerId,
		baseUrl,
		reasoning: definition.reasoning ?? false,
		...(definition.thinkingLevelMap && { thinkingLevelMap: definition.thinkingLevelMap }),
		input: definition.input ?? ["text"],
		...(definition.inputLimits && { inputLimits: definition.inputLimits }),
		cost: definition.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		...(definition.promptCache && { promptCache: definition.promptCache }),
		contextWindow: definition.contextWindow ?? 128000,
		maxTokens: definition.maxTokens ?? 16384,
		...(definition.samplingParams && { samplingParams: definition.samplingParams }),
		...(definition.samplingParamsByThinkingLevel && { samplingParamsByThinkingLevel: definition.samplingParamsByThinkingLevel }),
		...(compat && { compat }),
	};
}

function defaultChat(models: readonly AnyModel[], api: Api | undefined) {
	const chat = models.filter(model => isModelType(model, "chat"));
	return chat.find(model => model.api === api) ?? chat.find(model => model.api === "openai-completions") ?? chat[0];
}

function applyModelsJson(
	providerId: string,
	baseModels: readonly AnyModel[],
	config: ProviderConfig,
): AnyModel[] {
	if (config.oauth && !config.baseUrl) {
		throw new Error(`Provider ${providerId}: "baseUrl" is required when "oauth" is set.`);
	}
	if (!hasPiProviderSettings(config) && !(baseModels.length && (config.extraBody || config.dropParams))) {
		throw new Error(
			`Provider ${providerId}: must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".`,
		);
	}

	const models: AnyModel[] = baseModels.map((model) => {
		const baseUrl = config.oauth === "radius" ? model.baseUrl : (config.baseUrl ?? model.baseUrl);
		if (isModelType(model, "chat")) {
			const compat = mergeCompat(model.compat, config.compat);
			return { ...model, baseUrl, ...(compat && { compat }) };
		}

		if (isModelType(model, "classifier") && config.compat) {
			return { ...model, baseUrl, compat: { ...model.compat, ...config.compat } };
		}
		return { ...model, baseUrl };
	});
	for (const definition of config.models ?? []) {
		const existingIndex = models.findIndex((model) => isModelType(model, "chat") && model.id === definition.id);
		const defaults = existingIndex >= 0 ? models[existingIndex] : defaultChat(models, definition.api ?? config.api);
		const model = modelFromJson(providerId, definition, config, defaults);
		if (existingIndex >= 0) models[existingIndex] = model;
		else models.push(model);
	}
	return models;
}

export function configuredModels(id: string, base: readonly AnyModel[], config: ProviderConfig,
	headersByModel: ReadonlyMap<string, Record<string, string>>) {
	return applyModelsJson(id, base, config).map(model => {
		if (!isModelType(model, "chat")) return model;
		const override = config.modelOverrides?.[model.id];
		const configured = override ? applyModelOverride(model, override) : model;
		const headers = headersByModel.get(model.id);
		return headers ? { ...configured, headers: { ...model.headers, ...headers } } : configured;
	});
}
