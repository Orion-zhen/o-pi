import { classifierCompat, MERGED_COMPAT_FIELDS } from "../../../../../harness/models/config/compat.ts";
import { equalConfigValues } from "../../../../../harness/config/values.ts";
import { isRecord } from "../../../../../harness/platform/record.ts";
import type { ConfigObject } from "../../../../../harness/models/config/document.ts";
import type { ModelServicesDocument, SdkProtocols, SessionProtocols } from "../../../../../protocol/config/model-services.ts";
import { serviceCompatSettings } from "./compat-settings.ts";
import { inheritedProtocol, type DraftDefinition, type DraftProvider } from "./model-settings.ts";
import { formatIssues, hasPiProviderSettings, providerPath, type ConfigIssue } from "../../../../../harness/models/config/validation.ts";
import { thinkingSettings } from "./thinking-settings.ts";

// 仅 SDK 按键继承的对象逐字段比较，其余对象（含模板变量）整体比较。
const inheritedObjects = new Set([
	"compat", ...MERGED_COMPAT_FIELDS.map((key) => `compat.${key}`),
	"samplingParams",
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

export type ServiceView = ReturnType<typeof serviceViews>["services"][number];
export type ConfiguredModel = ServiceView["view"]["models"][number];

/** 解析模型表单的协议和默认值，不改写源文档。 */
function modelSettingsView(providerId: string, provider: DraftProvider, model: DraftDefinition, sdk: SdkProtocols | undefined) {
	const { id } = model;
	const inherited = inheritedProtocol(provider, sdk, id, model.type ?? "chat");
	const api = model.api ?? inherited?.api;
	const entry = { id, api, inheritLabel: inherited?.label };
	const shared = { name: id, input: ["text"] } satisfies Partial<DraftDefinition>;
	if (model.type === "image") {
		const defaults = { ...shared, output: ["image"] } satisfies Partial<typeof model>;
		return { ...entry, type: model.type, configured: model, defaults };
	}
	if (model.type === "classifier") {
		const systemOne = api === "typesafe-system-one" || api === "cloudflare-workers-ai-system-one";
		return { ...entry, type: model.type, configured: model, systemOne, defaults: { ...shared, compat: classifierCompat(provider.compat) ?? {} } };
	}
	const defaults = { ...shared, contextWindow: 128_000, reasoning: false };
	const compat = serviceCompatSettings(providerId, provider, api, model);
	const thinking = thinkingSettings(model, compat.capabilities);
	return { ...entry, type: "chat" as const, configured: model, defaults, compat, thinking };
}

function providerSettingsView(id: string, provider: DraftProvider, sdk: SdkProtocols | undefined) {
	const compat = serviceCompatSettings(id, provider, provider.api ?? sdk?.chat);
	const models = (provider.models ?? []).map((model, index) => ({ ...modelSettingsView(id, provider, model, sdk), index }));
	return { compat, models };
}

function protocolSource(config: DraftProvider, active: SessionProtocols[string] | undefined, builtin: SdkProtocols | undefined) {
	if (config.oauth) return active?.gateway === config.baseUrl ? active : undefined;
	return active && !active.gateway ? active : builtin;
}

export function serviceViews(providers: Record<string, DraftProvider>, issues: ConfigIssue[], builtins: ModelServicesDocument["sdk"], protocols: SessionProtocols | undefined) {
	const remaining = new Map(issues.map(issue => [issue.path, issue]));
	const services = Object.entries(providers).map(([id, config]) => {
		const sdk = protocols && protocolSource(config, protocols[id], builtins[id]);
		const view = providerSettingsView(id, config, sdk);
		const models = view.models.map(model => {
			const path = `${providerPath(id)}/models/${model.index}/contextWindow`;
			const issue = remaining.get(path);
			remaining.delete(path);
			const api = protocols && !model.api ? "必填" : undefined;
			const contextWindow = issue && (model.type === "classifier" && model.configured.contextWindow === undefined ? "必填" : issue.message);
			const error = [api && `API 协议：${api}`, contextWindow && `上下文 Token：${contextWindow}`].filter(Boolean).join("\n");
			return { ...model, errors: { api, contextWindow }, error };
		});
		const missing = !hasPiProviderSettings(config);
		const error = missing ? "请填写服务地址、认证信息或模型等有效设置。"
			: models.filter(model => model.error).map(model => `${model.id}: ${model.error}`).join("\n");
		return { id, config, view: { compat: view.compat, models, missing, error } };
	});
	return { services, error: formatIssues([...remaining.values()]) };
}

function comparableModel(view: ReturnType<typeof providerSettingsView>["models"][number]) {
	const model = view.configured;
	if (view.type !== "chat") return withoutDefaults(model, view.defaults);
	const fields = withoutDefaults(model, { ...view.defaults, compat: view.compat.defaults, samplingParams: {} });
	if (isRecord(fields.thinkingLevelMap)) {
		const map = { ...fields.thinkingLevelMap };
		for (const row of view.thinking.rows) if (!row.modified) delete map[row.level];
		if (Object.keys(map).length) fields.thinkingLevelMap = map;
		else delete fields.thinkingLevelMap;
	}
	return fields;
}

export function providerDefaults(id: string) {
	return { name: id, authHeader: false };
}

function comparableProvider(id: string, provider: DraftProvider) {
	const { models: _models, ...fields } = provider;
	// 会话目录可能覆盖内置协议。比较草稿时只忽略配置本身能确定的默认值。
	const { compat, models } = providerSettingsView(id, provider, undefined);
	const value = withoutDefaults(fields, { ...providerDefaults(id), compat: compat.defaults });
	if (models.length) value.models = models.map(comparableModel);
	return value;
}

export function comparableModelsDocument(document: { providers: Record<string, DraftProvider> }) {
	const providers = Object.fromEntries(Object.entries(document.providers).map(([id, provider]) => [id, comparableProvider(id, provider)]));
	return { ...document, providers };
}
