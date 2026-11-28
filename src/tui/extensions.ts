import type { ExtensionCommandContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import { createHarnessExtensions, type ExtensionProfile } from "../harness/extensions.ts";
import { createPruneExtension } from "../harness/extensions/prune.ts";
import { createSubagentExtension } from "../harness/extensions/subagent.ts";
import telemetry from "../harness/extensions/telemetry.ts";
import usage from "../harness/extensions/usage.ts";
import type { Presenter } from "../harness/presentation.ts";
import type { StatsSnapshot } from "../harness/stats/types.ts";
import type { LiveTelemetryReport } from "../harness/telemetry-report/live.ts";
import type { UsageSnapshot } from "../harness/usage/types.ts";
import tui from "./shell/extension.ts";
import terminalNotifications from "./notification.ts";

function tuiPresenter<T>(show: T): Presenter<T> { return { mode: "tui", show }; }

/** 终端入口装配呈现器，harness 不知道组件的路径和加载方式。 */
export const presentation = {
	tools: () => import("./views/tool-defaults/tool-selector.ts"),
	prune: () => import("./chat/prune/index.ts"),
	subagent: () => import("./chat/subagent/adapter.ts"),
	approvalGate: tuiPresenter(async (...args: Parameters<(typeof import("./views/approval/dialog.ts"))["openApprovalDialog"]>) =>
		(await import("./views/approval/dialog.ts")).openApprovalDialog(...args)),
	stats: tuiPresenter(async (ctx: ExtensionCommandContext, snapshot: StatsSnapshot) => {
		const { StatsViewer } = await import("./views/stats/stats-viewer.ts");
		await ctx.ui.custom<void>(
			(tui, theme, _keys, done) => new StatsViewer(snapshot, theme, () => tui.terminal.rows, done),
			{
				overlay: true,
				overlayOptions: { width: "90%", minWidth: 80 },
			},
		);
	}),
	usage: tuiPresenter(async (ctx: ExtensionCommandContext, snapshot: UsageSnapshot | "aborted") => {
		const { UsageViewer } = await import("./views/usage/viewer.ts");
		await ctx.ui.custom<void>(
			(tui, theme, _keys, done) => new UsageViewer(snapshot, theme, () => tui.terminal.rows, done),
			{
				overlay: true,
				overlayOptions: { anchor: "center", width: "90%", minWidth: 110, margin: 1 },
			},
		);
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
	telemetry: tuiPresenter(async (ctx: ExtensionCommandContext, report: LiveTelemetryReport) => {
		const { TelemetryViewer } = await import("./views/telemetry-report/viewer.ts");
		await ctx.ui.custom<void>(
			(tui, theme, _keys, done) => new TelemetryViewer(report, theme, () => tui.terminal.rows, done),
			{
				overlay: true,
				overlayOptions: { width: "90%", minWidth: 80 },
			},
		);
	}),
};

export function createTuiExtensions(profile: ExtensionProfile): InlineExtension[] {
	const { ssh } = profile;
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
		subagent: createSubagentExtension(presentation.subagent, undefined, ssh),
		telemetry: (pi, service) => telemetry(pi, service, presentation.telemetry),
	});
	return [
		...extensions,
		{ name: "tool-renderers", factory: (pi) => {
			let loaded: Promise<void> | undefined;
			pi.on("session_start", async (_event, ctx) => {
				if (ctx.mode !== "tui") return;
				loaded ??= import("./chat/tool-renderers.ts").then(({ registerToolRenderers }) => registerToolRenderers(pi, ssh === undefined));
				await loaded;
			});
		} },
		{ name: "tui", factory: pi => tui(pi, ssh?.workspace) },
		{ name: "notifications", factory: terminalNotifications },
	];
}
