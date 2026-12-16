import type { SessionEntry } from "../../harness/session/history/types.ts";
import type { WorkspaceRuntime } from "../../harness/runtime/open-session.ts";
import { sessionStats } from "../../harness/observability/stats/collector.ts";
import { createLiveTelemetryReport } from "../../harness/observability/telemetry/report/live.ts";
import type { ReportKind } from "../../protocol/actions.ts";
import type { ClientEvent } from "../../protocol/events.ts";

type ReportSource = { entry: SessionEntry | undefined; idle: boolean };

/** 每类报告在首个面板打开时生成，最后一个面板关闭时停止刷新。 */
export class SessionReports {
	private stats: Extract<ClientEvent, { type: "sessionStats" }> | undefined;
	private telemetry: Extract<ClientEvent, { type: "telemetry" }> | undefined;
	private source: ReportSource | undefined;
	private statsTimer: ReturnType<typeof setTimeout> | undefined;
	private telemetryTimer: ReturnType<typeof setTimeout> | undefined;
	private pending = Promise.resolve();
	private controller: AbortController | undefined;

	constructor(private runtime: WorkspaceRuntime, private publish: (event: ClientEvent) => void, private reportError: (error: unknown) => void) {}

	replay(listener: (event: ClientEvent) => void, report: ReportKind | undefined): void {
		if (report === "sessionStats" && this.stats) listener(this.stats);
		if (report === "telemetry" && this.telemetry) listener(this.telemetry);
	}
	setSubscriptions(kinds: ReadonlySet<ReportKind | undefined> | undefined): void {
		const { telemetry } = this.runtime;
		const live = kinds?.has("telemetry");
		if (live && !telemetry.onChange) {
			telemetry.onChange = () => this.refreshTelemetry(150);
			this.refreshTelemetry(0);
		} else if (!live && telemetry.onChange) {
			telemetry.onChange = undefined;
			clearTimeout(this.telemetryTimer);
			this.telemetryTimer = undefined;
			this.telemetry = undefined;
		}
		if (kinds?.has("sessionStats")) {
			if (!this.source) this.queueStats(0);
		} else if (this.source) {
			this.controller?.abort();
			clearTimeout(this.statsTimer);
			this.statsTimer = undefined;
			this.source = undefined;
			this.stats = undefined;
		}
	}
	private refreshTelemetry(delay: number): void {
		this.telemetryTimer ??= setTimeout(() => {
			this.telemetryTimer = undefined;
			const { session, telemetry } = this.runtime;
			try {
				this.telemetry = { type: "telemetry", sessionId: session.sessionId, value: createLiveTelemetryReport(telemetry.snapshot()) };
				this.publish(this.telemetry);
			} catch (error) { this.reportError(error); }
		}, delay);
	}
	refreshStats(force = false): void {
		if (!this.source) return;
		const { session } = this.runtime;
		if (!force && this.source.entry === session.sessionManager.getLeafEntry() && this.source.idle === session.isIdle) return;
		this.queueStats(150);
	}
	private queueStats(delay: number): void {
		const { session } = this.runtime;
		this.source = { entry: session.sessionManager.getLeafEntry(), idle: session.isIdle };
		this.controller?.abort();
		this.statsTimer ??= setTimeout(() => {
			this.statsTimer = undefined;
			const controller = this.controller = new AbortController();
			// 读取系统提示词不可中断，等待上次读取退出后再开始。
			this.pending = this.pending.then(() => this.loadStats(controller.signal));
		}, delay);
	}
	private async loadStats(signal: AbortSignal): Promise<void> {
		const { session, workspace } = this.runtime;
		const { sessionId } = session;
		try {
			const value = await sessionStats(session, workspace, signal);
			if (signal.aborted) return;
			this.stats = { type: "sessionStats", sessionId, value };
			this.publish(this.stats);
		} catch (error) { if (!signal.aborted) this.reportError(error); }
	}
	async dispose(): Promise<void> { this.setSubscriptions(undefined); await this.pending; }
}
