import { clampThinkingLevel, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";

import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionEntry } from "../../session/history/types.ts";
import { buildSessionProjection } from "../../session/history/projection.ts";
import type { WorkspaceSettings } from "../../session/settings/workspace.ts";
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

export function selectSessionModel(branch: SessionEntry[], settings: WorkspaceSettings, models: WorkspaceModels, favorite: Model<Api> | undefined, initial?: InitialSelection) {
	const available = models.getAvailableSnapshot();
	const explicit = initial?.model ? explicitModel(initial.model, available) : undefined;
	const context = buildSessionProjection(branch);
	const hasThinking = branch.some(entry => entry.type === "thinking_level_change");
	const selected = context.model;
	const saved = selected && models.getModel(selected.provider, selected.modelId);
	const restored = saved && (!context.messages.length || models.hasConfiguredAuth(saved.provider)) ? saved : undefined;
	const defaults = settings.model.value;
	const configured = defaults.default_provider && defaults.default_model && models.hasConfiguredAuth(defaults.default_provider)
		? models.getModel(defaults.default_provider, defaults.default_model) : undefined;
	const model = explicit?.model ?? restored ?? configured ?? favorite ?? available[0];
	const history = !explicit && restored && hasThinking ? context.thinkingLevel : undefined;
	const level = explicit?.thinking ?? initial?.thinkingLevel ?? history ?? defaultThinkingLevel(model, models, settings);
	const recorded = MODEL_THINKING_LEVELS.find(value => value === level);
	if (!recorded) throw new Error(`Unknown thinking level: ${level}`);
	const thinking = model ? clampThinkingLevel(model, recorded) : "off";
	const warning = !model ? "没有可用模型，请登录或配置模型服务。" : !explicit && selected && !restored
		? `Could not restore model ${selected.provider}/${selected.modelId}. Using ${model.provider}/${model.id}` : undefined;
	return { model, thinking, warning, context, hasThinking };
}

export function defaultThinkingLevel(model: Model<Api> | undefined, models: WorkspaceModels, settings: WorkspaceSettings) {
	return (model && models.defaultThinking(model)) ?? settings.getDefaultThinkingLevel();
}
