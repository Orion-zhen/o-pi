import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { telemetryReportDirectory } from "../../../platform/storage/paths.ts";
import { aggregateTelemetry } from "./aggregate.ts";
import { renderTelemetryHtml } from "./presentation/html.ts";
import { readTelemetryDirectory } from "./read.ts";
import type { TelemetryReportQuery } from "./types.ts";

interface GenerateTelemetryReportOptions {
	inputDirectory?: string;
	outputDirectory?: string;
	query?: TelemetryReportQuery;
}

export async function generateTelemetryReport(options: GenerateTelemetryReportOptions = {}) {
	const query = { ...options.query };
	if (query.from !== undefined) query.from = normalizeTimestamp(query.from, "--from");
	if (query.to !== undefined) query.to = normalizeTimestamp(query.to, "--to");
	const outputDirectory = path.resolve(options.outputDirectory ?? telemetryReportDirectory());
	const input = await readTelemetryDirectory(options.inputDirectory);
	const report = aggregateTelemetry(input.records, {
		query,
		inputFiles: input.files,
		invalidLines: input.invalid_lines,
	});
	await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
	await writeFile(path.join(outputDirectory, "report.json"), `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	await writeFile(path.join(outputDirectory, "report.html"), renderTelemetryHtml(report), { encoding: "utf8", mode: 0o600 });
	return { report, output_directory: outputDirectory };
}

function normalizeTimestamp(value: string, name: string): string {
	const timestamp = new Date(value);
	if (!Number.isFinite(timestamp.getTime())) throw new Error(`${name} must be a valid timestamp.`);
	return timestamp.toISOString();
}
