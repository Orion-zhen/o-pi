import { clampThinkingLevel, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionProjection } from "../../session/history/types.ts";
import type { ModelPreferences } from "../config/preferences.ts";
import { resolveModelScope } from "./scope.ts";
import type { WorkspaceModels } from "../workspace-models.ts";

export interface InitialSelection {
	model?: string | undefined;
	thinkingLevel?: ModelThinkingLevel;
}

function explicitModel(reference: string, available: readonly Model<Api>[]) {
	let scope = resolveModelScope([reference], available);
	let thinking: ModelThinkingLevel | undefined;
	const separator = reference.lastIndexOf(":");
	if (!scope.scopedModels.length && separator >= 0) {
		thinking = MODEL_THINKING_LEVELS.find(value => value === reference.slice(separator + 1));
		if (thinking) scope = resolveModelScope([reference.slice(0, separator)], available);
	}
	const model = scope.scopedModels[0];
	if (!model || scope.diagnostics.length || scope.scopedModels.length > 1) throw new Error(scope.diagnostics[0]?.message ?? `Ambiguous model: ${reference}`);
	return { model, thinking };
}

export function selectSessionModel(
	context: SessionProjection, defaults: ModelPreferences, models: WorkspaceModels, favorite: Model<Api> | undefined, initial?: InitialSelection,
) {
	function select(model: Model<Api> | undefined, level?: string, warning?: string) {
		const requested = level ?? defaultThinkingLevel(model, models, defaults);
		const recorded = MODEL_THINKING_LEVELS.find(value => value === requested);
		if (!recorded) throw new Error(`Unknown thinking level: ${requested}`);
		return { model, thinking: model ? clampThinkingLevel(model, recorded) : "off" as const, warning };
	}

	const available = models.getAvailableSnapshot();
	if (initial?.model) {
		const { model, thinking } = explicitModel(initial.model, available);
		return select(model, thinking ?? initial.thinkingLevel);
	}

	const saved = context.model;
	if (saved) {
		const model = models.getModel(saved.provider, saved.modelId);
		if (model && (!context.messages.length || models.hasConfiguredAuth(model.provider))) {
			return select(model, initial?.thinkingLevel ?? context.thinkingLevel);
		}
	}

	const { default_provider, default_model } = defaults;
	const configured = default_provider && default_model && models.hasConfiguredAuth(default_provider)
		? models.getModel(default_provider, default_model) : undefined;
	const model = configured ?? favorite ?? available[0];
	if (!model) return select(undefined, initial?.thinkingLevel, "没有可用模型，请登录或配置模型服务。");
	const warning = saved ? `Could not restore model ${saved.provider}/${saved.modelId}. Using ${model.provider}/${model.id}` : undefined;
	return select(model, initial?.thinkingLevel, warning);
}

export function defaultThinkingLevel(model: Model<Api> | undefined, models: WorkspaceModels, defaults: ModelPreferences) {
	return (model && models.defaultThinking(model)) ?? defaults.default_thinking_level;
}
