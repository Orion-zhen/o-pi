import { compile, type Schema } from "@earendil-works/pi-schema";
import type { ModelsConfig } from "./schema.ts";
import type { ModelsDocument } from "./document.ts";

const corePayloadFields = new Set(["model", "messages", "input", "tools", "stream", "system", "contents", "systemInstruction"]);

/** 宿主使用本地 schema，表单使用宿主发送的同一份 schema。校验不解析凭据。 */
export function createModelsValidator(schema: object) {
	const validator = compile(schema as Schema<ModelsConfig>);
	return (source: ModelsDocument): ModelsConfig => {
		const result = validator.validate(source);
		if (!result.ok) {
			const issues = result.errors.map(({ path, message }) => `${path || "/"}: ${message}`);
			throw new Error([...new Set(issues)].join("\n"));
		}
		const issues: string[] = [];
		for (const [id, provider] of Object.entries(result.value.providers)) {
			for (const key of ["timeoutMs", "maxRetries"]) {
				if (Object.hasOwn(provider, key)) issues.push(`providers.${id}.${key}: extension removed; remove this field to use SDK defaults`);
			}
			const ids = new Set<string>();
			for (const [index, model] of (provider.models ?? []).entries()) {
				if (ids.has(model.id)) issues.push(`providers.${id}.models[${index}].id: 重复的模型 ID`);
				ids.add(model.id);
			}
			for (const key of Object.keys(provider.extraBody ?? {})) {
				if (corePayloadFields.has(key)) issues.push(`${id}.extraBody cannot override "${key}"`);
			}
			for (const entry of [provider, ...(provider.models ?? []), ...Object.values(provider.modelOverrides ?? {})]) {
				for (const key of entry.dropParams ?? []) {
					if (corePayloadFields.has(key)) issues.push(`${id}.dropParams cannot remove "${key}"`);
				}
			}
		}
		if (issues.length) throw new Error(issues.join("\n"));
		return result.value;
	};
}
