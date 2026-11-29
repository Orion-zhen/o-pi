import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import llamaExtension from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/llama/index.js";
import { createGuiMcpExtension, type GuiMcpTools } from "./mcp-tools.ts";
import { createHarnessExtensions } from "../../../harness/extensions.ts";
import { registerAttention } from "../../../harness/attention.ts";
import { collectContextStats } from "../../../harness/extensions/stats.ts";
import usage from "../../../harness/extensions/usage.ts";
import type { UsageService } from "../../../harness/usage/service.ts";
import { createLiveTelemetryReport } from "../../../harness/telemetry-report/live.ts";
import { createSubagentExtension } from "../../../harness/extensions/subagent.ts";
import type { ToolSelectionController } from "../../../harness/tool-defaults/controller.ts";
import type { GuiDialogs } from "./dialogs.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";
import type { GuiReports } from "../projection/reports.ts";
import type { SessionApprovalStore } from "../../../harness/approval/rules/store.ts";
import autoTitle, { type AutoTitleGenerator, type AutoTitleState } from "../../../harness/extensions/auto-title.ts";
import modelServices from "../../../harness/extensions/model-services.ts";
import type { ModelsConfig } from "../../../harness/model-services/schema.ts";
import { lspManager, registerLspCommands } from "../../../harness/lsp/index.ts";

import type { SshExtensionSession } from "../../../harness/extensions/ssh-workspace.ts";

export interface GuiExtensionBindings {
	ssh?: SshExtensionSession;
	dialogs: GuiDialogs;
	approvalStore: SessionApprovalStore;
	signal: AbortSignal;
	titleGenerationChanged(state: AutoTitleState): void;
	bindAutoTitle(generate: AutoTitleGenerator | undefined): void;
	emit(event: GuiEvent): void;
	bindTools(controller: ToolSelectionController): void;
	bindMcp(tools: GuiMcpTools | null): void;
	bindModelServices(config: ModelsConfig | undefined): void;
	toolsChanged(): void;
	commandSignal(): AbortSignal;
	reports: GuiReports;
	usageService: UsageService;
}

export function createGuiExtensions({ ssh, dialogs, emit, bindTools, bindMcp, bindModelServices, toolsChanged, commandSignal, reports, usageService, approvalStore, signal, titleGenerationChanged, bindAutoTitle }: GuiExtensionBindings): InlineExtension[] {
	const extensions = createHarnessExtensions({
		...(ssh && { ssh }),
		factories: {
			"model-services": pi => modelServices(pi, bindModelServices),
			mcp: createGuiMcpExtension({
				bind: bindMcp, changed: toolsChanged, remote: !!ssh,
				openUrl: url => emit({ type: "auth", value: { type: "auth_url", url } }),
				showConfig: () => emit({ type: "panel", panel: { kind: "settings", category: "mcp" } }),
			}),
			"auto-title": pi => autoTitle(pi, { signal, changed: titleGenerationChanged, bind: bindAutoTitle }),
			// LSP 由宿主统一释放，回收单个会话不能重置其他会话的服务。
			lsp(pi) {
				registerLspCommands(pi, lspManager);
				pi.on("session_shutdown", async (event) => { if (event.reason === "reload") await lspManager.reload(); });
			},
			stats(pi) {
				reports.bindStats(ctx => collectContextStats(ctx, pi, ssh?.prompt));
				pi.registerCommand("stats", {
					description: "Show current session stats.",
					handler: async () => emit({ type: "sessionTab", tab: "stats" }),
				});
			},
			usage: pi => usage(pi, {
				mode: "gui", show: async (_ctx, value) => emit({ type: "panel", panel: { kind: "usage", value } }),
			}, usageService),
		},
		tools: {
			gui: { mode: "gui", show: () => emit({ type: "panel", panel: { kind: "tools" } }) },
			bindController: bindTools,
		},
		approvalPresenter: { mode: "gui", show: (_ui, ...args) => dialogs.approve(...args) },
		approvalStore,
		systemPresenter: { mode: "gui", show: async (_ctx, text) => emit({ type: "panel", panel: { kind: "system", text } }) },
		subagent: createSubagentExtension(undefined, {
			signal: commandSignal,
			onProgress: ({ result }) => emit({ type: "panel", panel: { kind: "subagents", details: result.details } }),
			present: (result) => emit({ type: "panel", panel: { kind: "subagents", details: result.details } }),
		}, ssh),
		telemetry(pi, service) {
			pi.registerCommand("telemetry", {
				description: "Show telemetry of current session.",
				handler: async () => emit({ type: "sessionTab", tab: "telemetry" }),
			});
			reports.bindTelemetry(() => createLiveTelemetryReport(service.snapshot()));
		},
	});
	return [
		{ name: "notifications", factory: (pi) => registerAttention(pi, (value) => emit({ type: "notification", value })) },
		{ name: "llama.cpp", builtin: true, factory: llamaExtension },
		...extensions,
	];
}
