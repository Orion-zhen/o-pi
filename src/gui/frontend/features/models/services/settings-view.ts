import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { equalConfigValues } from "../../../../../harness/config/values.ts";
import { isRecord } from "../../../../../harness/platform/record.ts";
import type { ConfigObject } from "../../../../../harness/models/config/document.ts";
import { MERGED_COMPAT_FIELDS, serviceCompatSettings } from "./compat-settings.ts";
import { modelLayers, type ModelSettings, type DraftFields, type DraftProvider } from "./model-settings.ts";
import { thinkingSettings } from "./thinking-settings.ts";

// 仅 SDK 按键继承的对象逐字段比较，其余对象（含模板变量）整体比较。
const inheritedObjects = new Set([
	"compat", ...MERGED_COMPAT_FIELDS.map((key) => `compat.${key}`),
	"thinkingLevelMap", "samplingParams", "samplingParamsByThinkingLevel",
	...MODEL_THINKING_LEVELS.map((level) => `samplingParamsByThinkingLevel.${level}`),
	"cost", "promptCache", "inputLimits", "inputLimits.images", "inputLimits.images.resize",
]);

function withoutDefaults(config: ConfigObject, defaults: ConfigObject, path = ""): ConfigObject {
	const result: ConfigObject = {};
	for (const [key, value] of Object.entries(config)) {
		const fallback = defaults[key];
		const field = path ? `${path}.${key}` : key;
		if (inheritedObjects.has(field) && isRecord(value) && isRecord(fallback)) {
			const nested = withoutDefaults(value, fallback, field);
			if (Object.keys(nested).length) result[key] = nested;
		} else if (!equalConfigValues(value, fallback)) {
			result[key] = value;
		}
	}
	return result;
}

function inheritedModelFields(model: ModelSettings): DraftFields | undefined {
	const defaults: DraftFields = { name: model.id, contextWindow: 128_000, input: ["text"], reasoning: false };
	if (model.kind === "definition") return defaults;
	if (!model.definition) return undefined;
	const { api, baseUrl, id, ...fields } = model.definition.configured;
	return { ...defaults, ...fields };
}

export type ModelSettingsView = ReturnType<typeof modelSettingsView>;

/** 表单重置和草稿比较只使用同一组继承值，不改写源文档。 */
export function modelSettingsView(providerId: string, provider: DraftProvider, model: ModelSettings) {
	const defaults = inheritedModelFields(model);
	const compat = serviceCompatSettings(providerId, provider, model);
	const thinking = thinkingSettings(model.id, model.configured, defaults, compat.capabilities);
	const overrides = withoutDefaults(model.configured, { ...defaults, compat: compat.defaults, samplingParams: defaults?.samplingParams ?? {} });
	if (defaults && isRecord(overrides.thinkingLevelMap)) {
		const map = { ...overrides.thinkingLevelMap };
		for (const row of thinking.rows) if (!row.modified) delete map[row.level];
		if (Object.keys(map).length) overrides.thinkingLevelMap = map;
		else delete overrides.thinkingLevelMap;
	}
	return { defaults: defaults ?? {}, compat, thinking, overrides };
}

export function providerDefaults(id: string) {
	return { name: id, authHeader: false };
}

function comparableProvider(id: string, provider: DraftProvider) {
	const { models, modelOverrides, ...fields } = provider;
	const compat = serviceCompatSettings(id, provider);
	const value = withoutDefaults(fields, { ...providerDefaults(id), compat: compat.defaults });
	const definitions: ConfigObject[] = [];
	const overrides: [string, ConfigObject][] = [];
	for (const model of modelLayers(provider)) {
		const fields = modelSettingsView(id, provider, model).overrides;
		if (model.kind === "definition") definitions.push(fields);
		else overrides.push([model.id, fields]);
	}
	if (definitions.length) value.models = definitions;
	if (overrides.length) value.modelOverrides = Object.fromEntries(overrides);
	return value;
}

export function comparableModelsDocument(document: { providers: Record<string, DraftProvider> }) {
	const providers = Object.fromEntries(Object.entries(document.providers).map(([id, provider]) => [id, comparableProvider(id, provider)]));
	return { ...document, providers };
}
