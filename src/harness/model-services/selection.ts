import { clampThinkingLevel, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";

import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionManager } from "../session/manager.ts";
import type { WorkspaceSettings } from "../runtime/settings.ts";
import { resolveModelScope } from "./scope.ts";
import type { WorkspaceModels } from "./workspace-models.ts";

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

export interface InitialSelection { provider?: string; model: string | undefined; thinkingLevel?: ModelThinkingLevel }

export function selectSessionModel(manager: SessionManager, settings: WorkspaceSettings, models: WorkspaceModels, initial?: InitialSelection) {
	if (initial?.model) {
		const scope = resolveModelScope([initial.model], models.getAvailableSnapshot());
		const selected = scope.scopedModels[0];
		if (!selected || scope.diagnostics.length || scope.scopedModels.length > 1) throw new Error(scope.diagnostics[0]?.message ?? `Ambiguous model: ${initial.model}`);
		return { model: selected.model, thinking: clampThinkingLevel(selected.model, initial.thinkingLevel ?? selected.thinkingLevel ?? settings.getDefaultThinkingLevel() ?? "medium"), warning: undefined };
	}
	if (initial?.provider) {
		const model = defaultAvailableModel(models.getAvailableSnapshot().filter(model => model.provider === initial.provider));
		if (!model) throw new Error("No available model for provider " + initial.provider);
		return { model, thinking: clampThinkingLevel(model, initial.thinkingLevel ?? settings.getDefaultThinkingLevel() ?? "medium"), warning: undefined };
	}
	const branch = manager.getBranch();
	const context = manager.buildSessionContext();
	const change = branch.findLast(entry => entry.type === "model_change");
	// 虚拟模型的回复记载物理模型，恢复时优先使用显式选择。
	const selected = change && models.getModel(change.provider, change.modelId)?.api === "pi-virtual" ? change : context.model;
	const saved = selected && models.getModel(selected.provider, selected.modelId);
	const restored = saved && (!context.messages.length || models.hasConfiguredAuth(saved.provider)) ? saved : undefined;
	const defaults = settings.getSettings();
	const configured = defaults.defaultProvider && defaults.defaultModel && models.hasConfiguredAuth(defaults.defaultProvider)
		? models.getModel(defaults.defaultProvider, defaults.defaultModel) : undefined;
	const model = restored ?? configured ?? defaultAvailableModel(models.getAvailableSnapshot());
	const level = initial?.thinkingLevel ?? (branch.some(entry => entry.type === "thinking_level_change") ? context.thinkingLevel
		: (model && !context.messages.length ? settings.getModelThinkingLevel(model.provider, model.id) : undefined) ?? settings.getDefaultThinkingLevel() ?? "medium");
	const recorded = MODEL_THINKING_LEVELS.find(value => value === level);
	if (!recorded) throw new Error(`Unknown thinking level: ${level}`);
	const thinking = model ? clampThinkingLevel(model, recorded) : "off";
	const warning = !model ? "没有可用模型，请登录或配置模型服务。" : selected && !restored
		? `Could not restore model ${selected.provider}/${selected.modelId}. Using ${model.provider}/${model.id}` : undefined;
	return { model, thinking, warning };
}

function defaultAvailableModel(available: readonly Model<Api>[]) {
	for (const [provider, id] of Object.entries(defaultModelPerProvider)) {
		const model = available.find(model => model.provider === provider && model.id === id);
		if (model) return model;
	}
	return available[0];
}
