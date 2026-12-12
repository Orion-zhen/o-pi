import type { SessionEntry } from "../../../harness/session/history/types.ts";
import type { WorkspaceRuntime } from "../../../harness/runtime/open-session.ts";
import { sessionStats } from "../../../harness/observability/stats/collector.ts";
import { createLiveTelemetryReport } from "../../../harness/observability/telemetry/report/live.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";

type ReportSource = { entry: SessionEntry | undefined; idle: boolean };

/** 统计依赖历史和运行状态，遥测还依赖在途工具数。树直接来自历史条目。 */
export class GuiReports {
	private stats: Extract<GuiEvent, { type: "sessionStats" }> | undefined;
	private telemetry: Extract<GuiEvent, { type: "telemetry" }> | undefined;
	private source: ReportSource | undefined;
	private tools = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private pending: Promise<void> | undefined;
	private statsDirty = false;
	private telemetryDirty = false;

	constructor(private runtime: WorkspaceRuntime, private publish: (event: GuiEvent) => void, private reportError: (error: unknown) => void) {}

	replay(listener: (event: GuiEvent) => void): void {
		if (this.stats) listener(this.stats);
		if (this.telemetry) listener(this.telemetry);
	}
	schedule(tools: number): void {
		const { session } = this.runtime;
		const entry = session.sessionManager.getLeafEntry();
		const idle = session.isIdle;
		if (!this.source || this.source.entry !== entry || this.source.idle !== idle) {
			this.source = { entry, idle };
			this.statsDirty = this.telemetryDirty = true;
		}
		if (tools !== this.tools) { this.tools = tools; this.telemetryDirty = true; }
		this.enqueue();
	}
	refreshStats(): void {
		if (!this.source) return;
		this.statsDirty = true;
		this.enqueue();
	}
	private enqueue(): void {
		if (this.pending || this.timer || !this.statsDirty && !this.telemetryDirty) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			if (this.source) this.pending = this.load(this.source).finally(() => { this.pending = undefined; this.enqueue(); });
		}, 150);
	}
	private async load(source: ReportSource): Promise<void> {
		const statsDirty = this.statsDirty;
		const telemetryDirty = this.telemetryDirty;
		this.statsDirty = this.telemetryDirty = false;
		const { session, workspace, telemetry } = this.runtime;
		const { sessionId } = session;
		if (telemetryDirty) {
			try {
				this.telemetry = { type: "telemetry", sessionId, value: createLiveTelemetryReport(telemetry.snapshot()) };
				this.publish(this.telemetry);
			} catch (error) { this.reportError(error); }
		}
		if (statsDirty) {
			try {
				const value = await sessionStats(session, workspace);
				if (this.source === source && !this.statsDirty) { this.stats = { type: "sessionStats", sessionId, value }; this.publish(this.stats); }
			} catch (error) { if (this.source === source) this.reportError(error); }
		}
	}
	invalidate(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.source = undefined;
		this.stats = undefined;
		this.telemetry = undefined;
		this.statsDirty = this.telemetryDirty = false;
	}
	async dispose(): Promise<void> { this.invalidate(); await this.pending; }
}
