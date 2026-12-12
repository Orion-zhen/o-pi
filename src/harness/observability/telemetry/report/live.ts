import type { TelemetryServiceSnapshot } from "../service.ts";
import { aggregateTelemetry } from "./aggregate.ts";

export function createLiveTelemetryReport({ records, ...snapshot }: TelemetryServiceSnapshot) {
	return { ...snapshot, report: aggregateTelemetry(records, { query: {}, inputFiles: [], invalidLines: 0 }) };
}
