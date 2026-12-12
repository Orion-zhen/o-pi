import { CACHE_WARMING_MODES } from "../../../harness/models/requests/cache-warming-mode.ts";
import { getCodexSpeed } from "../../../harness/models/codex-speed/state.ts";
import type { GuiSnapshot } from "../../shared/protocol/state.ts";
import type { WorkspaceRuntime } from "../../../harness/runtime/open-session.ts";
import { guiModel } from "../session/runtime.ts";

/** 仅投影运行状态与配置。会话历史、工具和命令由各自的读取路径提供。 */
export function sessionStatus({ session, services }: WorkspaceRuntime) {
	const defaults = services.settingsManager.model.global;
	const { compaction, cache_warming, steering_mode, follow_up_mode, images } = services.settingsManager.session.global;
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
		thinkingLevels: session.getAvailableThinkingLevels(),
		context: session.recovery.getContextUsage() ?? null,
		queue: session.input.queue,
		cacheWarmingModes: CACHE_WARMING_MODES,
		settings: {
			cacheWarming: cache_warming,
			compaction: compaction.enabled,
			reserveTokens: compaction.reserve_tokens,
			keepRecentTokens: compaction.keep_recent_tokens,
			steering: steering_mode,
			followUp: follow_up_mode,
			autoResize: images.auto_resize,
			blockImages: images.block_images,
		},
		providers: services.modelRuntime.getProviders().map(provider => ({
			id: provider.id, name: provider.name, apiKey: provider.auth.apiKey?.login !== undefined,
			oauth: provider.auth.oauth !== undefined, authenticated: services.modelRuntime.hasConfiguredAuth(provider.id),
		})),
	} satisfies Partial<GuiSnapshot>;
}
