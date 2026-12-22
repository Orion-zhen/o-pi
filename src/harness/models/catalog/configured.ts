import { type Model, type Api, type AnyModel, type BaseModel, type Provider, isModelType, mergeHeaders } from "@earendil-works/pi-ai";
import { modelApis, ModelConfigError } from "./apis.ts";
import { modelKey, overrideKeys } from "../model.ts";
import { classifierCompat, mergeCompat } from "../config/compat.ts";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { hasPiProviderSettings } from "../config/validation.ts";
import type { ModelDefinition, ProviderConfig } from "../config/schema.ts";

type ModelOverride = NonNullable<ProviderConfig["modelOverrides"]>[string];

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

function sharedOverride(model: AnyModel, override: Pick<ModelOverride, "name" | "input" | "inputLimits" | "cost">) {
	const inputLimits = mergeInputLimits(model.inputLimits, override.inputLimits);
	return {
		name: override.name ?? model.name,
		input: override.input ?? model.input,
		cost: { ...model.cost, ...override.cost },
		...(inputLimits && { inputLimits }),
	};
}

function applyModelOverride(model: AnyModel, config: ProviderConfig): AnyModel {
	if (isModelType(model, "image")) {
		const override = config.imageModelOverrides?.[model.id];
		return override ? { ...model, ...sharedOverride(model, override), output: override.output ?? model.output } : model;
	}
	if (isModelType(model, "classifier")) {
		const override = config.classifierModelOverrides?.[model.id];
		if (!override) return model;
		return {
			...model, ...sharedOverride(model, override),
			contextWindow: override.contextWindow ?? model.contextWindow,
			...(override.compat && { compat: { ...model.compat, ...override.compat } }),
		};
	}
	const override = config.modelOverrides?.[model.id];
	if (!override) return model;
	const compat = mergeCompat(model.compat, override.compat);
	const sampling = mergeSamplingParamsByThinkingLevel(model.samplingParamsByThinkingLevel, override.samplingParamsByThinkingLevel);
	return {
		...model, ...sharedOverride(model, override),
		reasoning: override.reasoning ?? model.reasoning,
		contextWindow: override.contextWindow ?? model.contextWindow,
		maxTokens: override.maxTokens ?? model.maxTokens,
		...(override.thinkingLevelMap && { thinkingLevelMap: { ...model.thinkingLevelMap, ...override.thinkingLevelMap } }),
		...(override.promptCache && { promptCache: { ...model.promptCache, ...override.promptCache } }),
		...(override.samplingParams && { samplingParams: { ...model.samplingParams, ...override.samplingParams } }),
		...(sampling && { samplingParamsByThinkingLevel: sampling }),
		...(compat && { compat }),
	};
}

export function declaredConnection(config: ProviderConfig, model: ModelDefinition) {
	const type = model.type ?? "chat";
	const api = model.api ?? (type === "chat" ? config.api : undefined);
	return { type, api, baseUrl: model.baseUrl ?? config.baseUrl };
}

function resolveConnection(providerId: string, definition: ModelDefinition, config: ProviderConfig, base: Provider | undefined, match: AnyModel | undefined) {
	let { type, api, baseUrl } = declaredConnection(config, definition);
	if (!api || !baseUrl) {
		const defaults = match ?? (type === "chat" ? defaultChat(providerModels(base), api) : undefined);
		api ??= defaults?.api;
		baseUrl ??= defaults?.baseUrl;
	}
	if (!api) {
		const level = type === "chat" ? "provider or model" : `${type} model`;
		throw new ModelConfigError(`Provider ${providerId}, model ${definition.id}: no "api" specified. Set at ${level} level.`);
	}
	modelApis[type](base, { provider: providerId, id: definition.id, api });
	if (!baseUrl) throw new ModelConfigError(`Provider ${providerId}, model ${definition.id}: "baseUrl" is required when defining custom models.`);
	return { api, baseUrl };
}

function modelFromJson(providerId: string, definition: ModelDefinition, providerConfig: ProviderConfig, connection: { api: string; baseUrl: string }): AnyModel {
	const shared: BaseModel<string> = {
		id: definition.id,
		name: definition.name ?? definition.id,
		provider: providerId,
		...connection,
		input: definition.input ?? ["text"],
		...(definition.inputLimits && { inputLimits: definition.inputLimits }),
		cost: definition.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	if (definition.type === "image") return { ...shared, type: "image", output: definition.output ?? ["image"] };
	if (definition.type === "classifier") {
		const compat = classifierCompat(providerConfig.compat);
		return {
			...shared, type: "classifier", contextWindow: definition.contextWindow,
			...((compat || definition.compat) && { compat: { ...compat, ...definition.compat } }),
		};
	}
	const compat = mergeCompat(providerConfig.compat, definition.compat);
	return {
		...shared,
		reasoning: definition.reasoning ?? false,
		...(definition.thinkingLevelMap && { thinkingLevelMap: definition.thinkingLevelMap }),
		...(definition.promptCache && { promptCache: definition.promptCache }),
		contextWindow: definition.contextWindow ?? 128000,
		maxTokens: definition.maxTokens ?? 16384,
		...(definition.samplingParams && { samplingParams: definition.samplingParams }),
		...(definition.samplingParamsByThinkingLevel && { samplingParamsByThinkingLevel: definition.samplingParamsByThinkingLevel }),
		...(compat && { compat }),
	};
}

const emptyModels: readonly AnyModel[] = [];
export function providerModels(provider: Provider | undefined) {
	return provider?.getAllModels?.() ?? provider?.getModels() ?? emptyModels;
}

function defaultChat(models: readonly AnyModel[], api?: Api) {
	const chat = models.filter(model => isModelType(model, "chat"));
	const preferred = api && chat.find(model => model.api === api);
	return preferred || chat.find(model => model.api === "openai-completions") || chat[0];
}

export function sdkProtocols(models: readonly AnyModel[]) {
	const chat = defaultChat(models)?.api;
	const apis: Record<string, string> = {};
	for (const model of models) {
		if (!isModelType(model, "chat") || model.api !== chat) apis[modelKey(model)] = model.api;
	}
	return { ...(chat && { chat }), apis };
}

/** 保存和加载都先从原始目录解析连接，用户定义之间不互相继承。 */
export function resolveDefinitions(id: string, config: ProviderConfig, base: Provider | undefined) {
	const source = providerModels(base);
	if (!hasPiProviderSettings(config) && !(source.length && (config.extraBody || config.dropParams))) {
		throw new ModelConfigError(`Provider ${id}: no provider settings or models specified.`);
	}
	if (config.api) modelApis.chat(base, { provider: id, api: config.api });
	const definitions = new Map<string, { definition: ModelDefinition; connection: { api: string; baseUrl: string } }>();
	if (!config.models?.length) return definitions;
	const originals = new Map(source.map(model => [modelKey(model), model]));
	for (const definition of config.models) {
		const key = modelKey(definition);
		const connection = resolveConnection(id, definition, config, base, originals.get(key));
		definitions.set(key, { definition, connection });
	}
	return definitions;
}

function chatOptions(config: ProviderConfig, model: Model<Api>, definition: ModelDefinition | undefined) {
	const chat = definition?.type === "image" || definition?.type === "classifier" ? undefined : definition;
	const override = config.modelOverrides?.[model.id];
	// 只认显式费率，不能把 SDK 补齐的零费率当作用户配置的免费模型。
	const cost = override?.cost ? { ...chat?.cost, ...override.cost } : chat?.cost;
	const free = cost?.input === 0 && cost.output === 0 && cost.cacheRead === 0 && cost.cacheWrite === 0
		&& !model.cost.imageOutput && !model.cost.tiers?.length;
	const dropParams = [...(config.dropParams ?? []), ...(override?.dropParams ?? chat?.dropParams ?? [])];
	// OpenAI 未显式设置输出上限时交给服务端决定，保温仍使用适配器生成的预算。
	const omitLimit = (model.api === "openai-completions" || model.api === "openai-responses")
		&& (override?.maxTokens ?? chat?.maxTokens) === undefined;
	return {
		free, extraBody: config.extraBody, explicitDropParams: dropParams,
		dropParams: omitLimit ? [...dropParams, "max_tokens", "max_completion_tokens", "max_output_tokens"] : dropParams,
		defaultThinkingLevel: override?.defaultThinkingLevel ?? chat?.defaultThinkingLevel,
	};
}
export type ChatOptions = ReturnType<typeof chatOptions>;

export function configuredModels(id: string, config: ProviderConfig, base: Provider | undefined) {
	const source = providerModels(base);
	const definitions = resolveDefinitions(id, config, base);
	const systemOne = classifierCompat(config.compat);
	const models = new Map<string, AnyModel>();
	for (const model of source) {
		const key = modelKey(model);
		const baseUrl = config.oauth === "radius" ? model.baseUrl : (config.baseUrl ?? model.baseUrl);
		if (isModelType(model, "chat")) {
			const compat = mergeCompat(model.compat, config.compat);
			models.set(key, { ...model, baseUrl, ...(compat && { compat }) });
		} else if (isModelType(model, "classifier") && systemOne) {
			models.set(key, { ...model, baseUrl, compat: { ...model.compat, ...systemOne } });
		} else models.set(key, { ...model, baseUrl });
	}
	for (const [key, { definition, connection }] of definitions) {
		models.set(key, modelFromJson(id, definition, config, connection));
	}
	const templates = new Map<string, Record<string, string>>();
	const options = new Map<string, ChatOptions>();
	const all = Array.from(models, ([key, original]) => {
		const model = applyModelOverride(original, config);
		const definition = definitions.get(key)?.definition;
		if (isModelType(model, "chat")) options.set(model.id, chatOptions(config, model, definition));
		const override = config[overrideKeys[model.type ?? "chat"]]?.[model.id];
		const headers = mergeHeaders(definition?.headers, override?.headers);
		if (!headers) return model;
		// 配置和模型头不含 SDK 请求选项中的 null 删除标记。
		templates.set(key, headers as Record<string, string>);
		return { ...model, headers: mergeHeaders(model.headers, headers) as Record<string, string> };
	});
	return { source, all, chat: all.filter(model => isModelType(model, "chat")), templates, options };
}
