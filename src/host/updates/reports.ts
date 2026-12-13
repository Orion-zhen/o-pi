import type { SessionEntry } from "../../harness/session/history/types.ts";
import type { WorkspaceRuntime } from "../../harness/runtime/open-session.ts";
import { sessionStats } from "../../harness/observability/stats/collector.ts";
import { createLiveTelemetryReport } from "../../harness/observability/telemetry/report/live.ts";
import type { ClientEvent } from "../../protocol/events.ts";

type ReportSource = { entry: SessionEntry | undefined; idle: boolean };

/** 统计随历史和运行状态刷新，遥测由采集器通知。两者合并发布。 */
export class SessionReports {
	private stats: Extract<ClientEvent, { type: "sessionStats" }> | undefined;
	private telemetry: Extract<ClientEvent, { type: "telemetry" }> | undefined;
	private source: ReportSource | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private pending: Promise<void> | undefined;
	private statsDirty = false;
	private telemetryDirty = false;

	constructor(private runtime: WorkspaceRuntime, private publish: (event: ClientEvent) => void, private reportError: (error: unknown) => void) {}

	replay(listener: (event: ClientEvent) => void): void {
		if (this.stats) listener(this.stats);
		if (this.telemetry) listener(this.telemetry);
	}
	schedule(): void {
		const { session, telemetry } = this.runtime;
		const entry = session.sessionManager.getLeafEntry();
		const idle = session.isIdle;
		if (this.source && this.source.entry === entry && this.source.idle === idle) return;
		if (!this.source) {
			telemetry.onChange = () => { this.telemetryDirty = true; this.enqueue(); };
			this.telemetryDirty = true;
		}
		this.source = { entry, idle };
		this.refreshStats();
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
		const { statsDirty, telemetryDirty } = this;
		this.statsDirty = this.telemetryDirty = false;
		const { session, workspace, telemetry } = this.runtime;
		const { sessionId } = session;
		if (telemetryDirty) {
			try {
				this.telemetry = { type: "telemetry", sessionId, value: createLiveTelemetryReport(telemetry.snapshot()) };
				this.publish(this.telemetry);
			} catch (error) { this.reportError(error); }
		}
		if (!statsDirty) return;
		try {
			const value = await sessionStats(session, workspace);
			if (this.source !== source || this.statsDirty) return;
			this.stats = { type: "sessionStats", sessionId, value };
			this.publish(this.stats);
		} catch (error) { if (this.source === source) this.reportError(error); }
	}
	invalidate(): void {
		this.runtime.telemetry.onChange = undefined;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.source = undefined;
		this.stats = undefined;
		this.telemetry = undefined;
		this.statsDirty = this.telemetryDirty = false;
	}
	async dispose(): Promise<void> { this.invalidate(); await this.pending; }
}
