import type { TitlePresentation } from "../../../harness/session/auto-title/session.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import { openWorkspaceSession } from "../../../harness/runtime/open-session.ts";
import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { SessionStartEvent } from "../../../harness/session/events.ts";
import type { RemoteWorkspace } from "../../../harness/workspace/remote/workspace.ts";
import type { ObserveSubagent } from "../../../harness/tools/subagent/types.ts";
import type { UsageService } from "../../../harness/models/usage/service.ts";
import { createLiveTelemetryReport } from "../../../harness/observability/telemetry/report/live.ts";
import type { GuiDialogs } from "./dialogs.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";
import type { GuiReports } from "../projection/reports.ts";
import type { SessionApprovalStore } from "../../../harness/tools/approval/rules/store.ts";
import { sessionStats } from "../../../harness/observability/stats/session.ts";
export { sessionCommandSource } from "../../../harness/session/commands.ts";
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
		presentation: { observeSubagent: bindings.observeSubagent, ui: bindings.dialogs.context(), approval: (...args) => bindings.dialogs.approve(...args), store: bindings.approvalStore },
		sessionPresentation: { usageService: bindings.usageService, resourceWarnings: warnings => bindings.dialogs.resourceWarnings(warnings),
			attention: value => bindings.emit({ type: "notification", value }),
			usage: value => bindings.emit({ type: "panel", panel: { kind: "usage", value } }) },
		onModels(config, error) {
			bindings.modelServices.bind(config);
			if (error) bindings.dialogs.notify(error, "error");
		},
	});
	const { session, workspace, telemetry } = runtime;
	bindings.reports.bindTelemetry(() => createLiveTelemetryReport(telemetry.snapshot()));
	bindings.reports.bindStats(() => sessionStats(session, workspace));
	modelScope.initialize(runtime.scope, runtime.defaultScope, cachedScope);
	const seen = new Set<string>();
	for (const { type, message } of runtime.diagnostics) {
		const key = `${type}\0${message}`;
		if (!seen.has(key)) bindings.dialogs.notify(message, type);
		seen.add(key);
	}
	return runtime;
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
