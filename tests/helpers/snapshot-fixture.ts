import type { ModelInfo, SessionSnapshot } from "../../src/protocol/session-snapshot.ts";

export function modelFixture(overrides: Partial<ModelInfo> = {}): ModelInfo {
	return {
		provider: "test", id: "test", name: "Test", rank: 0, contextWindow: 128000,
		thinking: { levels: ["off"], resolved: { off: "off", minimal: "off", low: "off", medium: "off", high: "off", xhigh: "off", max: "off" } },
		...overrides,
	};
}

export function sessionSnapshot(): SessionSnapshot {
	return {
		cwd: "/fixture", homeDirectory: "/home/test", leafId: null, sessionId: "fixture", name: "测试会话", titleGeneration: null,
		remoteDisconnected: false, canSubmit: true, canChangeSession: true, running: false, canResume: false, pausing: false,
		liveTools: [], streaming: false, retrying: false, compacting: false,
		contextEntryIds: [], inputHistory: [], entries: [], streamingMessage: null,
		model: null, codexSpeed: null, models: [], scopedModels: [], modelScopeChanged: false, modelServicesRevision: 0,
		defaultModel: { provider: null, id: null, thinking: "medium" },
		thinking: "off", context: null,
		stats: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 },
		queue: { steering: [], followUp: [] },
		settings: {
			cache_warming: "idle", steering_mode: "all", follow_up_mode: "all",
			compaction: { enabled: false, model: null, thinking_level: null, reserve_tokens: 16384, keep_recent_tokens: 20000, model_overrides: {} },
			branch_summary: { reserve_tokens: 16384 }, images: { auto_resize: true, block_images: false },
		},
		commands: [], tools: [], modelTools: [], toolDefaultsChanged: false, toolPreset: null, providers: [], bashCommand: null, bashOutput: "",
	};
}
