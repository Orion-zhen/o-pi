import { DEFAULT_COMPACTION_SETTINGS, type AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { CACHE_WARMING_MODES } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import type { ToolSelectionController } from "../../../harness/tool-defaults/controller.ts";
import type { GuiToolSelectionItem } from "../../shared/config/mcp.ts";
import { getCodexSpeed } from "../../../harness/codex-speed/state.ts";
import type { GuiSnapshot } from "../../shared/protocol/state.ts";
import { guiModel } from "../session/runtime.ts";
import { builtinCommands } from "../session/commands.ts";
import { isEditableTool } from "../../../harness/tool-defaults/types.ts";
import { matchingToolPreset } from "../../../harness/tool-defaults/presets.ts";
import type { GuiHistory } from "./history.ts";
import { summarizeSessionUsage } from "../../../harness/stats/usage.ts";

type ToolProjection = Pick<GuiSnapshot, "tools" | "modelTools" | "toolDefaultsChanged" | "toolPreset">;
type PresentationState = ToolProjection & Pick<
	GuiSnapshot,
	"cwd" | "titleGeneration" | "remoteDisconnected" | "canSubmit" | "canChangeSession" | "commandRunning" | "liveTools" | "history" | "bashCommand" | "bashOutput" | "scopedModels" | "modelScopeChanged" | "modelServicesRevision" | "streamingMessage"
>;

export function collectGuiTools({ session, services }: AgentSessionRuntime, selection: ToolSelectionController,
	mcpTools: GuiToolSelectionItem[], hiddenTools: readonly string[] | undefined): ToolProjection {
	const allTools = session.getAllTools();
	const activeTools = session.getActiveToolNames();
	const descriptions = new Map(session.state.tools.map((tool) => [tool.name, tool.description]));
	const mcpNames = new Set(mcpTools.map((tool) => tool.name));
	const selectionTools = selection.listTools(allTools, activeTools);
	const editable = selectionTools.filter(isEditableTool);
	const ordinaryTools = selectionTools.filter((tool) => !mcpNames.has(tool.name));
	const callableTools = new Set(session.getCallableToolNames());
	const hidden = new Set(hiddenTools);
	if (!ordinaryTools.some((tool) => tool.name === "tool_search" && tool.enabled)) hidden.add("tool_search");
	return {
		tools: [...ordinaryTools, ...mcpTools].map((tool) => ({ ...tool, description: descriptions.get(tool.name) ?? tool.description, callable: callableTools.has(tool.name) })),
		modelTools: activeTools.filter(name => !hidden.has(name)),
		toolDefaultsChanged: selection.defaultChanges(editable, session, services.settingsManager.getGlobalSettings().defaultTools),
		toolPreset: matchingToolPreset(session, editable.filter(tool => !mcpNames.has(tool.name))),
	};
}

/** 从 SDK 当前状态投影界面快照，不保存另一份会话。 */
export function collectGuiSnapshot({ session, services }: AgentSessionRuntime, presentation: PresentationState, history: GuiHistory): GuiSnapshot {
	const { usage } = summarizeSessionUsage(session.sessionManager.getEntries());
	const routed = session.routedModel;
	const defaults = services.settingsManager.getGlobalSettings();
	const compaction = { ...DEFAULT_COMPACTION_SETTINGS, ...defaults.compaction };
	const commands = new Map<string, { name: string; description: string }>();
	for (const command of [
		...session.extensionRunner
			.getRegisteredCommands()
			.map(({ name, description }) => ({ name, description: description ?? "" })),
		...builtinCommands,
		...session.promptTemplates.map(({ name, description }) => ({ name, description })),
		...services.resourceLoader
			.getSkills()
			.skills.map(({ name, description }) => ({ name: `skill:${name}`, description })),
	])
		if (!commands.has(command.name)) commands.set(command.name, command);
	return {
		...presentation,
		leafId: session.sessionManager.getLeafId(),
		sessionId: session.sessionId,
		name: session.sessionName ?? "未命名会话",
		streaming: session.isStreaming,
		retrying: session.isRetrying,
		compacting: session.isCompacting,
		running: !session.isIdle || session.isBashRunning || presentation.commandRunning,
		// context_edit 只改变模型上下文，聊天区继续展示原始历史。
		...history.project(session.sessionManager),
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
		context: session.getContextUsage() ?? null,
		stats: { tokens: usage.totalObservedTokens, cost: usage.costUsd ?? 0, costFromProvider: usage.costFromProvider === true },
		// SDK 原地追加队列，快照必须持有独立数组供增量比较。
		queue: { steering: [...session.getSteeringMessages()], followUp: [...session.getFollowUpMessages()] },
		cacheWarmingModes: CACHE_WARMING_MODES,
		settings: {
			cacheWarming: services.settingsManager.getCacheWarmingMode(),
			compaction: session.autoCompactionEnabled,
			reserveTokens: compaction.reserveTokens,
			keepRecentTokens: compaction.keepRecentTokens,
			retry: session.autoRetryEnabled,
			steering: session.steeringMode,
			followUp: session.followUpMode,
			autoResize: services.settingsManager.getImageAutoResize(),
			blockImages: services.settingsManager.getBlockImages(),
		},
		commands: [...commands.values()],
		providers: services.modelRuntime
			.getProviders()
			.map((provider) => ({
				id: provider.id,
				name: provider.name,
				apiKey: provider.auth.apiKey?.login !== undefined,
				oauth: provider.auth.oauth !== undefined,
				authenticated: services.modelRuntime.hasConfiguredAuth(provider.id),
			})),
	};
}
