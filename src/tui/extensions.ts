import type { ExtensionCommandContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import { createHarnessExtensions, type ExtensionProfile } from "../harness/extensions/index.ts";
import { createPruneExtension } from "../harness/extensions/prune.ts";
import telemetry from "../harness/extensions/telemetry.ts";
import usage from "../harness/extensions/usage.ts";
import type { CliRemoteWorkspace } from "../harness/remote-workspaces/cli/run.ts";
import type { Presenter } from "../harness/presentation/presenter.ts";
import type { StatsSnapshot } from "../harness/stats/types.ts";
import type { LiveTelemetryReport } from "../harness/telemetry/report/types.ts";
import type { UsageSnapshot } from "../harness/usage/types.ts";
import { openScrollViewer } from "./components/scroll-viewer.ts";
import tui from "./shell/extension.ts";
import terminalNotifications from "./notification.ts";

type ReportContext = { ui: Pick<ExtensionCommandContext["ui"], "custom"> };
const fullReport = { bodyRowsRatio: 0.8, fillBody: true, overlayOptions: { width: "90%", minWidth: 80 } } as const;
const usageReport = { bodyRowsRatio: 0.72, fillBody: false, overlayOptions: { anchor: "center", width: "90%", minWidth: 110, margin: 1 } } as const;

function tuiPresenter<T>(show: T): Presenter<T> { return { mode: "tui", show }; }

/** 终端入口装配呈现器，harness 不知道组件的路径和加载方式。 */
export const presentation = {
	tools: () => import("./views/tool-defaults/tool-selector.ts"),
	prune: () => import("./chat/prune/index.ts"),
	subagent: () => import("./chat/subagent/adapter.ts"),
	approvalGate: tuiPresenter(async (...args: Parameters<(typeof import("./views/approval/dialog.ts"))["openApprovalDialog"]>) =>
		(await import("./views/approval/dialog.ts")).openApprovalDialog(...args)),
	stats: tuiPresenter(async (ctx: ReportContext, snapshot: StatsSnapshot) => {
		const { renderStats } = await import("./views/stats/render-stats.ts");
		await openScrollViewer(ctx.ui, fullReport, width => renderStats(snapshot, width));
	}),
	usage: tuiPresenter(async (ctx: ReportContext, snapshot: UsageSnapshot | "aborted") => {
		const { renderUsage } = await import("../harness/usage/presentation/render.ts");
		await openScrollViewer(ctx.ui, usageReport, (width, theme) => renderUsage(snapshot, width, {
			formatProviderHeading: heading => theme.fg("accent", theme.bold(heading)),
		}));
	}),
	systemPrompt: tuiPresenter(async (ctx: ExtensionCommandContext, prompt: string) => {
		const { SystemPromptViewer } = await import("./views/system-prompt/viewer.ts");
		const model = ctx.model;
		const scope = model === undefined ? {} : { provider: model.provider, modelId: model.id, baseUrl: model.baseUrl };
		await ctx.ui.custom<void>(
			(tui, theme, _keys, done) => new SystemPromptViewer(prompt, theme, () => tui.terminal.rows, done, scope),
			{
				overlay: true,
				overlayOptions: { width: "90%", minWidth: 80 },
			},
		);
	}),
	telemetry: tuiPresenter(async (ctx: ReportContext, report: LiveTelemetryReport) => {
		const { renderLiveTelemetry } = await import("./views/telemetry-report/render-live.ts");
		await openScrollViewer(ctx.ui, fullReport, (width, theme) => renderLiveTelemetry(report, width, theme));
	}),
};

export function createTuiExtensions(profile: ExtensionProfile, remote?: CliRemoteWorkspace): InlineExtension[] {
	const extensions = createHarnessExtensions({
		...profile,
		factories: {
			prune: createPruneExtension(presentation.prune),
			usage: pi => usage(pi, presentation.usage),
		},
		tools: { loadTui: presentation.tools },
		approvalPresenter: presentation.approvalGate,
		statsPresenter: presentation.stats,
		systemPresenter: presentation.systemPrompt,
		subagent: { loadTui: presentation.subagent },
		telemetry: (pi, service) => telemetry(pi, service, presentation.telemetry),
	});
	return [
		...extensions,
		{ name: "tool-renderers", factory: (pi) => {
			let loaded: Promise<void> | undefined;
			pi.on("session_start", async (_event, ctx) => {
				if (ctx.mode !== "tui") return;
				loaded ??= import("./chat/tool-renderers.ts").then(({ registerToolRenderers }) => registerToolRenderers(pi, remote === undefined));
				await loaded;
			});
		} },
		{ name: "tui", factory: pi => tui(pi, remote) },
		{ name: "notifications", factory: terminalNotifications },
	];
}
