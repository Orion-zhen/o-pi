import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { getCodexSpeed } from "../../harness/models/codex-speed/state.ts";
import type { ModelInfo, SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";

/** 仅投影运行状态与配置。会话历史、工具和命令由各自的读取路径提供。 */
export function sessionStatus(session: WorkspaceSession) {
	const { model, settingsManager, modelRuntime } = session;
	const defaults = settingsManager.model.global;
	return {
		streaming: session.isStreaming,
		canResume: session.canResume,
		pausing: session.suspension.requested,
		retrying: session.recovery.isRetrying,
		compacting: session.recovery.summaryStatus,
		model: model ? modelInfo(model) : null,
		codexSpeed: getCodexSpeed(model?.provider, session.sessionManager.getBranch()),
		models: modelRuntime.getAvailableSnapshot().map(modelInfo),
		defaultModel: {
			provider: defaults.default_provider,
			id: defaults.default_model,
			thinking: defaults.default_thinking_level,
		},
		thinking: session.thinkingLevel,
		context: session.recovery.getContextUsage() ?? null,
		queue: session.input.queue,
		settings: settingsManager.session.global,
		providers: modelRuntime.getProviders().map(provider => ({
			id: provider.id, name: provider.name, apiKey: provider.auth.apiKey?.login !== undefined,
			oauth: provider.auth.oauth !== undefined, authenticated: modelRuntime.hasConfiguredAuth(provider.id),
		})),
	} satisfies Partial<SessionSnapshot>;
}

function modelInfo(model: Model<Api>): ModelInfo {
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
