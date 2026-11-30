import type { TelemetryServiceSnapshot } from "../service.ts";
import { aggregateTelemetry } from "./aggregate.ts";
import type { LiveTelemetryReport } from "./types.ts";

/** Analyze the current collector snapshot with the same kernel as the offline report. */
export function createLiveTelemetryReport(
	snapshot: TelemetryServiceSnapshot,
	generatedAt = new Date().toISOString(),
): LiveTelemetryReport {
	return {
		report: aggregateTelemetry(snapshot.records, { generatedAt, query: {}, inputFiles: [], invalidLines: 0 }),
		...(snapshot.run_id === undefined ? {} : { run_id: snapshot.run_id }),
		...(snapshot.session_id === undefined ? {} : { session_id: snapshot.session_id }),
		enabled: snapshot.enabled,
		pending_calls: snapshot.pending_calls,
	};
}
