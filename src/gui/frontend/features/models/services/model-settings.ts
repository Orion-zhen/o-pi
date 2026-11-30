import type { ProviderConfig } from "../../../../../harness/model-services/schema.ts";
import type { ConfigObject } from "../../../../../harness/model-services/document.ts";

// 表单允许数字输入处于中间态，其余字段结构来自通过校验的源码或表单控件。
type Override = NonNullable<ProviderConfig["modelOverrides"]>[string];
export type DraftFields = ConfigObject & Omit<Override, "contextWindow" | "maxTokens"> & {
	contextWindow?: number | string;
	maxTokens?: number | string;
};
type DraftDefinition = DraftFields & { id: string; api?: string; baseUrl?: string };
export type DraftProvider = Omit<ProviderConfig, "models" | "modelOverrides"> & {
	models?: DraftDefinition[];
	modelOverrides?: Record<string, DraftFields>;
};

type Definition = { kind: "definition"; id: string; index: number; configured: DraftDefinition };
export type ModelSettings = Definition | { kind: "override"; id: string; configured: DraftFields; definition: Definition | undefined };

/** 定义保持文件顺序，覆盖只关联同名的本地定义。 */
export function* modelLayers(provider: DraftProvider): Generator<ModelSettings> {
	const definitions = new Map<string, Definition>();
	for (const [index, configured] of (provider.models ?? []).entries()) {
		const model: Definition = { kind: "definition", id: configured.id, index, configured };
		definitions.set(model.id, model);
		yield model;
	}
	for (const [id, configured] of Object.entries(provider.modelOverrides ?? {})) {
		yield { kind: "override", id, configured, definition: definitions.get(id) };
	}
}

export function configuredModels(provider: DraftProvider): ModelSettings[] {
	const visible = new Map<string, ModelSettings>();
	for (const model of modelLayers(provider)) visible.set(model.id, model);
	return [...visible.values()];
}
