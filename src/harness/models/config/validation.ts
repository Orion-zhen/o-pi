import { compile, type Schema } from "@earendil-works/pi-schema";
import { isRecord } from "../../platform/record.ts";
import { modelKey } from "../model.ts";
import type { ModelsConfig, ProviderConfig } from "./schema.ts";

const corePayloadFields = new Set(["model", "messages", "input", "tools", "stream", "system", "contents", "systemInstruction"]);

export function hasPiProviderSettings(config: Omit<ProviderConfig, "models"> & { models?: readonly unknown[] }): boolean {
	return !!(config.models?.length || config.baseUrl || config.headers || config.compat ||
		[config.modelOverrides, config.classifierModelOverrides, config.imageModelOverrides].some(map => map && Object.keys(map).length) ||
		config.apiKey || config.authHeader !== undefined);
}

export interface ConfigIssue { path: string; message: string }

function pointerKey(key: string) {
	return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function providerPath(id: string) {
	return `/providers/${pointerKey(id)}`;
}

export function formatIssues(issues: ConfigIssue[]) {
	return [...new Set(issues.map(({ path, message }) => `${path || "/"}: ${message}`))].join("\n");
}

// pi-schema 按 type 定位联合分支。只在诊断副本补齐默认值，以便错误指向实际字段。
function withChatType(source: { providers: Record<string, unknown> }) {
	const diagnostic = structuredClone(source);
	for (const provider of Object.values(diagnostic.providers)) {
		if (!isRecord(provider) || !Array.isArray(provider.models)) continue;
		for (const model of provider.models) {
			if (isRecord(model) && model.type === undefined) model.type = "chat";
		}
	}
	return diagnostic;
}

/** 宿主使用本地 schema，表单使用宿主发送的同一份 schema。校验不解析凭据。 */
export function createModelsValidator(schema: object) {
	const validator = compile(schema as Schema<ModelsConfig>);
	return (source: { providers: Record<string, unknown> }): { value: ModelsConfig | undefined; issues: ConfigIssue[] } => {
		if (!validator.check(source)) return { value: undefined, issues: validator.errors(withChatType(source)) };
		const issues: ConfigIssue[] = [];
		for (const [id, provider] of Object.entries(source.providers)) {
			const path = providerPath(id);
			for (const key of ["timeoutMs", "maxRetries"]) {
				if (Object.hasOwn(provider, key)) issues.push({ path: `${path}/${key}`, message: "extension removed; remove this field to use SDK defaults" });
			}
			const checkDropParams = (path: string, params?: string[]) => {
				for (const key of params ?? []) {
					if (corePayloadFields.has(key)) issues.push({ path: `${path}/dropParams`, message: `cannot remove "${key}"` });
				}
			};
			checkDropParams(path, provider.dropParams);
			for (const [model, override] of Object.entries(provider.modelOverrides ?? {})) {
				checkDropParams(`${path}/modelOverrides/${pointerKey(model)}`, override.dropParams);
			}
			const ids = new Set<string>();
			for (const [index, model] of (provider.models ?? []).entries()) {
				const entry = `${path}/models/${index}`;
				if (model.type === undefined || model.type === "chat") checkDropParams(entry, model.dropParams);
				const key = modelKey(model);
				if (ids.has(key)) issues.push({ path: `${entry}/id`, message: "重复的模型 ID" });
				ids.add(key);
			}
			for (const key of Object.keys(provider.extraBody ?? {})) {
				if (corePayloadFields.has(key)) issues.push({ path: `${path}/extraBody`, message: `cannot override "${key}"` });
			}
		}
		return { value: issues.length ? undefined : source, issues };
	};
}
