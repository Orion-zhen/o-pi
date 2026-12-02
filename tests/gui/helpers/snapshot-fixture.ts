import { CACHE_WARMING_MODES } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import type { GuiModel, GuiSnapshot } from "../../../src/gui/shared/protocol/state.ts";

export function guiModelFixture(overrides: Partial<GuiModel> = {}): GuiModel {
	return {
		provider: "test", id: "test", name: "Test", contextWindow: 128000,
		thinking: { levels: ["off"], resolved: { off: "off", minimal: "off", low: "off", medium: "off", high: "off", xhigh: "off", max: "off" } },
		...overrides,
	};
}

export function guiSnapshot(): GuiSnapshot {
	return {
		cwd: "/fixture", leafId: null, sessionId: "fixture", name: "测试会话", titleGeneration: null,
		remoteDisconnected: false, canSubmit: true, canChangeSession: true, running: false, commandRunning: false,
		liveTools: [], streaming: false, retrying: false, compacting: false,
		contextEntryIds: [], history: [], entries: [], streamingMessage: null,
		model: null, codexSpeed: null, routedModel: null, models: [], scopedModels: [], modelScopeChanged: false, modelServicesRevision: 0,
		defaultModel: { provider: null, id: null, thinking: null },
		thinking: "off", thinkingLevels: ["off", "high"], context: null,
		stats: { tokens: 0, cost: 0, costFromProvider: false },
		queue: { steering: [], followUp: [] },
		cacheWarmingModes: CACHE_WARMING_MODES,
		settings: { cacheWarming: "idle", compaction: false, reserveTokens: 16384, keepRecentTokens: 20000, retry: false, steering: "all", followUp: "all", autoResize: true, blockImages: false },
		commands: [], tools: [], modelTools: [], toolDefaultsChanged: false, toolPreset: null, providers: [], bashCommand: null, bashOutput: "",
	};
}
