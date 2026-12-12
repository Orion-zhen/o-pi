import { type Model, type Api, type AnyModel, isModelType } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { ProviderConfig } from "../config/schema.ts";
type ModelsJsonModelOverride = NonNullable<ProviderConfig["modelOverrides"]>[string];
type ModelsJsonModel = NonNullable<ProviderConfig["models"]>[number];
function mergeCompat(
	base: Model<Api>["compat"],
	override: Model<Api>["compat"] | ModelsJsonModelOverride["compat"],
): Model<Api>["compat"] {
	if (!override) return base;
	const merged = { ...base, ...override } as NonNullable<Model<Api>["compat"]>;
	const baseNested = base as Record<string, unknown> | undefined;
	const overrideNested = override as Record<string, unknown>;
	const mergedNested = merged as Record<string, unknown>;
	for (const key of ["openRouterRouting", "vercelGatewayRouting", "chatTemplateKwargs", "chatTemplateArgs"] as const) {
		const baseValue = baseNested?.[key];
		const overrideValue = overrideNested[key];
		if (
			(typeof baseValue === "object" && baseValue !== null) ||
			(typeof overrideValue === "object" && overrideValue !== null)
		) {
			mergedNested[key] = { ...(baseValue as object | undefined), ...(overrideValue as object | undefined) };
		}
	}
	return merged;
}

function mergeInputLimits(
	base: Model<Api>["inputLimits"],
	override: ModelsJsonModelOverride["inputLimits"],
): Model<Api>["inputLimits"] {
	if (!override) return base;
	return {
		...base,
		...override,
		images: override.images
			? {
					...base?.images,
					...override.images,
					resize: override.images.resize
						? { ...base?.images?.resize, ...override.images.resize }
						: base?.images?.resize,
				}
			: base?.images,
	};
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

function applyModelOverride(model: Model<Api>, override: ModelsJsonModelOverride): Model<Api> {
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
	definition: ModelsJsonModel,
	providerConfig: ProviderConfig,
	defaults: Model<Api> | undefined,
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

function findModelDefaults(models: readonly AnyModel[], modelId: string, api?: Api): Model<Api> | undefined {
	const chatModels = models.filter((model) => isModelType(model, "chat"));
	return (
		chatModels.find((model) => model.id === modelId) ??
		(api ? chatModels.find((model) => model.api === api) : undefined) ??
		chatModels.find((model) => model.api === "openai-completions") ??
		chatModels[0]
	);
}

function applyModelsJson(
	providerId: string,
	baseModels: readonly AnyModel[],
	config: ProviderConfig,
): AnyModel[] {
	if (config.oauth && !config.baseUrl) {
		throw new Error(`Provider ${providerId}: "baseUrl" is required when "oauth" is set.`);
	}
	const hasOverrides = config.modelOverrides && Object.keys(config.modelOverrides).length > 0;
	if (
		!config.models?.length &&
		!config.baseUrl &&
		!config.headers &&
		!config.compat &&
		!hasOverrides &&
		!(baseModels.length && (config.extraBody || config.dropParams)) &&
		!config.apiKey &&
		!config.oauth &&
		config.authHeader === undefined
	) {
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
		const defaults = findModelDefaults(models, definition.id, definition.api ?? config.api);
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
