import type { TitlePresentation } from "../../../harness/auto-title/session.ts";
import type { SessionManager } from "../../../harness/session/manager.ts";
import { openWorkspaceSession } from "../../../harness/runtime/open-session.ts";
import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionStartEvent } from "../../../harness/runtime/session/types.ts";
import type { RemoteWorkspace } from "../../../harness/remote-workspaces/workspace.ts";
import type { ObserveSubagent } from "../../../harness/subagent/types.ts";
import type { UsageService } from "../../../harness/usage/service.ts";
import { createLiveTelemetryReport } from "../../../harness/telemetry/report/live.ts";
import type { GuiDialogs } from "./dialogs.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";
import type { GuiReports } from "../projection/reports.ts";
import type { SessionApprovalStore } from "../../../harness/approval/rules/store.ts";
import { collectStatsSnapshot } from "../../../harness/stats/collector.ts";
import type { CommandSource } from "./commands.ts";
import type { GuiModelScope } from "./models.ts";
import type { GuiModel } from "../../shared/protocol/state.ts";
import type { GuiModelServices } from "./model-services.ts";

interface GuiSessionBindings {
	dialogs: GuiDialogs;
	approvalStore: SessionApprovalStore;
	emit(event: GuiEvent): void;
	observeSubagent: ObserveSubagent;
	reports: GuiReports;
	usageService: UsageService;
}

export type GuiRuntime = Awaited<ReturnType<typeof createGuiRuntime>>;

export async function createGuiRuntime(
	bindings: GuiSessionBindings & { toolsChanged(): void; title: TitlePresentation; signal: AbortSignal; trust: Map<string, boolean>; remote: RemoteWorkspace | undefined; modelServices: GuiModelServices },
	sessionManager: SessionManager,
	initialEvent: SessionStartEvent,
	cachedScope: string[] | undefined,
	modelScope: GuiModelScope,
) {
	const runtime = await openWorkspaceSession(sessionManager, { trust: bindings.trust, remote: bindings.remote, selectTrust: (title, choices) => bindings.dialogs.context().select(title, choices, { signal: bindings.signal }), signal: bindings.signal,
		event: initialEvent, cachedScope, title: bindings.title,
		mcp: { changed: bindings.toolsChanged, ui: bindings.dialogs.context(), openUrl: url => bindings.emit({ type: "auth", value: { type: "auth_url", url } }),
			openConfig: () => bindings.emit({ type: "panel", panel: { kind: "settings", category: "mcp" } }) },
		presentation: { observeSubagent: bindings.observeSubagent, ui: bindings.dialogs.context(), approval: { mode: "gui", show: (_ui, ...args) => bindings.dialogs.approve(...args) }, store: bindings.approvalStore },
		sessionPresentation: { usageService: bindings.usageService, attention: value => bindings.emit({ type: "notification", value }),
			usage: value => bindings.emit({ type: "panel", panel: { kind: "usage", value } }) },
		onModels(config, error) {
			bindings.modelServices.bind(config);
			if (error) bindings.dialogs.notify(error, "error");
		},
	});
	const { session, workspace, telemetry } = runtime;
	bindings.reports.bindTelemetry(() => createLiveTelemetryReport(telemetry.snapshot()));
	bindings.reports.bindStats(async () => {
		const system = await session.readSystemPrompt();
		return collectStatsSnapshot({ cwd: workspace.site.cwd(runtime), model: session.model, getEntries: () => sessionManager.getEntries(),
			getBranch: () => sessionManager.getBranch(), isUsingSubscription: () => !!session.model && session.modelRuntime.isUsingOAuth(session.model.provider),
			isIdle: () => session.isIdle, getContextUsage: () => session.recovery.getContextUsage(), getSystemPrompt: () => system,
			getSystemPromptOptions: () => session.loadout.promptOptions }, { getAllTools: () => session.loadout.getAllTools(),
			getActiveTools: () => session.loadout.getActiveToolNames(), getThinkingLevel: () => session.thinkingLevel });
	});
	modelScope.initialize(runtime.scope, runtime.defaultScope);
	const seen = new Set<string>();
	for (const { type, message } of runtime.diagnostics) {
		const key = `${type}\0${message}`;
		if (!seen.has(key)) bindings.dialogs.notify(message, type);
		seen.add(key);
	}
	return runtime;
}

export function sessionCommandSource({ session }: GuiRuntime): CommandSource {
	return {
		registered: () => [...(session.mcp.command ? [session.mcp.command] : []), ...session.tools.commands, ...session.bindings.commands],
		command: name => name === "mcp" ? session.mcp.command : session.tools.commands.find(c => c.name === name) ?? session.bindings.commands.find(c => c.name === name),
		templates: () => session.promptTemplates,
		skills: () => [...session.resources.skills.values()],
		thinking: () => session.getAvailableThinkingLevels(),
		name: () => session.sessionName,
		lastReply: () => session.getLastAssistantText(),
	};
}

export function guiModel(model: Model<Api>): GuiModel {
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
