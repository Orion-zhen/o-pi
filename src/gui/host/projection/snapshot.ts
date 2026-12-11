import { DEFAULT_COMPACTION_SETTINGS } from "../../../harness/runtime/settings.ts";
import { CACHE_WARMING_MODES } from "../../../harness/runtime/cache-warming-mode.ts";
import { getCodexSpeed } from "../../../harness/codex-speed/state.ts";
import { guiModel, type GuiRuntime } from "../session/runtime.ts";

/** 仅投影运行状态与配置。会话历史、工具和命令由各自的读取路径提供。 */
export function sessionStatus({ session, services }: GuiRuntime) {
	const routed = session.routedModel;
	const defaults = services.settingsManager.getGlobalSettings();
	const compaction = { ...DEFAULT_COMPACTION_SETTINGS, ...defaults.compaction };
	return {
		streaming: session.isStreaming,
		retrying: session.recovery.isRetrying,
		compacting: session.recovery.isCompacting,
		model: session.model ? guiModel(session.model) : null,
		codexSpeed: getCodexSpeed(session.model?.provider, session.sessionManager.getBranch()),
		routedModel: routed ? { model: guiModel(routed.model), ...(routed.thinkingLevel === undefined ? {} : { thinkingLevel: routed.thinkingLevel }) } : null,
		models: services.modelRuntime.getAvailableSnapshot().map(guiModel),
		defaultModel: {
			provider: defaults.defaultProvider ?? null,
			id: defaults.defaultModel ?? null,
			thinking: defaults.defaultThinkingLevel ?? null,
		},
		thinking: session.thinkingLevel,
		thinkingLevels: session.getAvailableThinkingLevels(),
		context: session.recovery.getContextUsage() ?? null,
		queue: { steering: [...session.input.getSteeringMessages()], followUp: [...session.input.getFollowUpMessages()] },
		cacheWarmingModes: CACHE_WARMING_MODES,
		settings: {
			cacheWarming: services.settingsManager.getCacheWarmingMode(),
			compaction: session.recovery.autoCompactionEnabled,
			reserveTokens: compaction.reserveTokens,
			keepRecentTokens: compaction.keepRecentTokens,
			retry: session.recovery.autoRetryEnabled,
			steering: session.steeringMode,
			followUp: session.followUpMode,
			autoResize: services.settingsManager.getImageAutoResize(),
			blockImages: services.settingsManager.getBlockImages(),
		},
		providers: services.modelRuntime.getProviders().map(provider => ({
			id: provider.id, name: provider.name, apiKey: provider.auth.apiKey?.login !== undefined,
			oauth: provider.auth.oauth !== undefined, authenticated: services.modelRuntime.hasConfiguredAuth(provider.id),
		})),
	};
}
