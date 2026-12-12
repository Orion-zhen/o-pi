import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { getCodexSpeed } from "../../../harness/models/codex-speed/state.ts";
import type { GuiModel, GuiSnapshot } from "../../shared/protocol/state.ts";
import type { WorkspaceRuntime } from "../../../harness/runtime/open-session.ts";

/** 仅投影运行状态与配置。会话历史、工具和命令由各自的读取路径提供。 */
export function sessionStatus({ session, services }: WorkspaceRuntime) {
	const defaults = services.settingsManager.model.global;
	return {
		streaming: session.isStreaming,
		retrying: session.recovery.isRetrying,
		compacting: session.recovery.summaryStatus,
		model: session.model ? guiModel(session.model) : null,
		codexSpeed: getCodexSpeed(session.model?.provider, session.sessionManager.getBranch()),
		models: services.modelRuntime.getAvailableSnapshot().map(guiModel),
		defaultModel: {
			provider: defaults.default_provider,
			id: defaults.default_model,
			thinking: defaults.default_thinking_level,
		},
		thinking: session.thinkingLevel,
		context: session.recovery.getContextUsage() ?? null,
		queue: session.input.queue,
		settings: services.settingsManager.session.global,
		providers: services.modelRuntime.getProviders().map(provider => ({
			id: provider.id, name: provider.name, apiKey: provider.auth.apiKey?.login !== undefined,
			oauth: provider.auth.oauth !== undefined, authenticated: services.modelRuntime.hasConfiguredAuth(provider.id),
		})),
	} satisfies Partial<GuiSnapshot>;
}

function guiModel(model: Model<Api>): GuiModel {
	return {
		id: model.id, provider: model.provider, name: model.name, contextWindow: model.contextWindow,
		...(model.label !== undefined && { label: model.label }),
		...(model.rank !== undefined && { rank: model.rank }),
		thinking: {
			levels: getSupportedThinkingLevels(model),
			resolved: Object.fromEntries(MODEL_THINKING_LEVELS.map((level) => [level, clampThinkingLevel(model, level)])),
		},
	};
}
