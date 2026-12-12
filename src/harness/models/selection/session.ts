import { clampThinkingLevel, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";

import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionEntry } from "../../session/history/types.ts";
import { buildSessionProjection } from "../../session/history/projection.ts";
import type { WorkspaceSettings } from "../../session/settings/workspace.ts";
import { resolveModelScope } from "./scope.ts";
import type { WorkspaceModels } from "../workspace-models.ts";

const defaultModelPerProvider = {
	"amazon-bedrock": "us.anthropic.claude-opus-5-5",
	"ant-ling": "Ling-3.1-flash",
	anthropic: "claude-opus-5-5",
	openai: "gpt-6.2-sol",
	azure: "gpt-6.2-sol",
	"openai-codex": "gpt-6.2-sol",
	radius: "deepseek-v4.1-flash",
	nvidia: "nvidia/nemotron-3.5-super-vl-120b-a12b",
	deepseek: "deepseek-v4-pro",
	google: "gemini-4-argon",
	"google-vertex": "gemini-4-argon",
	"github-copilot": "gpt-6.1-sol",
	openrouter: "moonshotai/kimi-k2.7-code",
	"vercel-ai-gateway": "zai/glm-5.3",
	xai: "grok-4.7",
	groq: "openai/gpt-oss-120b",
	cerebras: "gpt-oss-120b",
	zai: "glm-5.3",
	"zai-coding-cn": "glm-5.3",
	mistral: "mistral-medium-latest",
	minimax: "MiniMax-M3",
	"minimax-cn": "MiniMax-M3",
	moonshotai: "kimi-k2.7-code",
	"moonshotai-cn": "kimi-k2.7-code",
	huggingface: "moonshotai/Kimi-K2.7-Code",
	fireworks: "accounts/fireworks/models/kimi-k3",
	together: "moonshotai/Kimi-K3",
	baseten: "zai-org/GLM-5.3",
	opencode: "kimi-k3.1-pro",
	"opencode-go": "kimi-k3.1-pro",
	"kimi-coding": "kimi-for-coding",
	meta: "muse-spark-1.3",
	"cloudflare-workers-ai": "@cf/zai-org/glm-5.3",
	"cloudflare-ai-gateway": "workers-ai/@cf/zai-org/glm-5.3",
	"qwen-token-plan": "qwen3.8-max",
	"qwen-token-plan-cn": "qwen3.8-max",
	"qwen-token-plan-individual": "qwen3.8-max",
	"qwen-token-plan-individual-cn": "qwen3.8-max",
	xiaomi: "mimo-v2.6-pro",
	"xiaomi-token-plan-cn": "mimo-v2.6-pro",
	"xiaomi-token-plan-ams": "mimo-v2.6-pro",
	"xiaomi-token-plan-sgp": "mimo-v2.6-pro",
};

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
	const defaults = settings.getSettings();
	const configured = defaults.defaultProvider && defaults.defaultModel && models.hasConfiguredAuth(defaults.defaultProvider)
		? models.getModel(defaults.defaultProvider, defaults.defaultModel) : undefined;
	const model = explicit?.model ?? restored ?? configured ?? favorite ?? defaultAvailableModel(available);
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
	return (model && models.defaultThinking(model)) ?? settings.getDefaultThinkingLevel() ?? "medium";
}

export function defaultAvailableModel(available: readonly Model<Api>[]) {
	for (const [provider, id] of Object.entries(defaultModelPerProvider)) {
		const model = available.find(model => model.provider === provider && model.id === id);
		if (model) return model;
	}
	return available[0];
}
