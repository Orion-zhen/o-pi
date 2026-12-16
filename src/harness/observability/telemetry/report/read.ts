import { compile } from "@earendil-works/pi-schema";
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { telemetryRunsDirectory } from "../../../platform/storage/paths.ts";
import { recordSchema, type TelemetryRecord } from "../types.ts";

const MAX_JSONL_LINE_CHARS = 1_000_000;
const isRecord = compile(recordSchema).check;

function parseLine(line: string): TelemetryRecord | undefined {
	if (line.length > MAX_JSONL_LINE_CHARS) return;
	try {
		const record: unknown = JSON.parse(line);
		if (!isRecord(record)) return;
		if (record.type === "call") {
			if (record.batch && record.batch.index >= record.batch.size) return;
			record.started_at = new Date(record.started_at).toISOString();
			record.ended_at = new Date(record.ended_at).toISOString();
		}
		record.at = new Date(record.at).toISOString();
		return record;
	} catch {
		// JSON 损坏或时间无效时只跳过当前行。
		return;
	}
}

export async function readTelemetryDirectory(inputDirectory?: string) {
	const directory = path.resolve(inputDirectory ?? telemetryRunsDirectory());
	const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
		if (inputDirectory === undefined && error instanceof Error && "code" in error && error.code === "ENOENT") return [];
		throw error;
	});
	const files = entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
		.map((entry) => entry.name)
		.sort();
	const records: TelemetryRecord[] = [];
	let invalidLines = 0;
	for (const file of files) {
		const input = createReadStream(path.join(directory, file), { encoding: "utf8" });
		const lines = createInterface({ input, crlfDelay: Infinity });
		try {
			for await (const line of lines) {
				if (!line.trim()) continue;
				const record = parseLine(line);
				if (record) records.push(record);
				else invalidLines++;
			}
		} finally {
			lines.close();
			input.destroy();
		}
	}
	return { records, invalid_lines: invalidLines, files };
}
