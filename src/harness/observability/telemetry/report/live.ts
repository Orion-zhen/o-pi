import type { TelemetryServiceSnapshot } from "../service.ts";
import { aggregateTelemetry } from "./aggregate.ts";
import type { LiveTelemetryReport } from "./types.ts";

/** Analyze the current collector snapshot with the same kernel as the offline report. */
export function createLiveTelemetryReport({ records, ...snapshot }: TelemetryServiceSnapshot): LiveTelemetryReport {
	return { ...snapshot, report: aggregateTelemetry(records, { query: {}, inputFiles: [], invalidLines: 0 }) };
}
