import { DEFAULT_COMPACTION_SETTINGS } from "../../../harness/session/settings/workspace.ts";
import { CACHE_WARMING_MODES } from "../../../harness/models/requests/cache-warming-mode.ts";
import { getCodexSpeed } from "../../../harness/models/codex-speed/state.ts";
import type { GuiSnapshot } from "../../shared/protocol/state.ts";
import type { WorkspaceRuntime } from "../../../harness/runtime/open-session.ts";
import { guiModel } from "../session/runtime.ts";

/** 仅投影运行状态与配置。会话历史、工具和命令由各自的读取路径提供。 */
export function sessionStatus({ session, services }: WorkspaceRuntime) {
	const defaults = services.settingsManager.getGlobalSettings();
	const compaction = { ...DEFAULT_COMPACTION_SETTINGS, ...defaults.compaction };
	return {
		streaming: session.isStreaming,
		retrying: session.recovery.isRetrying,
		compacting: session.recovery.summaryStatus,
		model: session.model ? guiModel(session.model) : null,
		codexSpeed: getCodexSpeed(session.model?.provider, session.sessionManager.getBranch()),
		models: services.modelRuntime.getAvailableSnapshot().map(guiModel),
		defaultModel: {
			provider: defaults.defaultProvider ?? null,
			id: defaults.defaultModel ?? null,
			thinking: defaults.defaultThinkingLevel ?? null,
		},
		thinking: session.thinkingLevel,
		thinkingLevels: session.getAvailableThinkingLevels(),
		context: session.recovery.getContextUsage() ?? null,
		queue: session.input.queue,
		cacheWarmingModes: CACHE_WARMING_MODES,
		settings: {
			cacheWarming: services.settingsManager.getCacheWarmingMode(),
			compaction: session.settingsManager.getCompactionEnabled(),
			reserveTokens: compaction.reserveTokens,
			keepRecentTokens: compaction.keepRecentTokens,
			retry: session.settingsManager.getRetryEnabled(),
			steering: session.steeringMode,
			followUp: session.followUpMode,
			autoResize: services.settingsManager.getImageAutoResize(),
			blockImages: services.settingsManager.getBlockImages(),
		},
		providers: services.modelRuntime.getProviders().map(provider => ({
			id: provider.id, name: provider.name, apiKey: provider.auth.apiKey?.login !== undefined,
			oauth: provider.auth.oauth !== undefined, authenticated: services.modelRuntime.hasConfiguredAuth(provider.id),
		})),
	} satisfies Partial<GuiSnapshot>;
}
