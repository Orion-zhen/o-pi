import { fields } from "../../../observability/telemetry/projection.ts";
import type { ToolTelemetry } from "../../../observability/telemetry/types.ts";
import { parseReadRanges } from "../../../platform/text/read-ranges.ts";
import type { ReadFileSuccess, ReadParams } from "../read/types.ts";
import { isFailed, type ToolOutcome } from "../shared/result.ts";
import { failureFields, pathTarget, projectFileInput } from "./common.ts";

const readInput = projectFileInput<ReadParams>(["path", "lines", "pages"], "file");

export const readTelemetry = {
	input(params) {
		const facts = readInput(params);
		if (params.lines !== undefined) {
			const parsed = parseReadRanges(params.lines, "lines");
			if (parsed.ok) facts.targets = parsed.value.map(range => pathTarget(params.path, "file", range.start, range.end));
		}
		return facts;
	},
	result(details) {
		if (isFailed(details)) return { fields: failureFields(details) };
		const skill = details.skill_resource;
		const media = !("media_type" in details) ? { truncated: details.truncated || undefined }
			: details.media_type === "image" ? { media_type: details.media_type }
			: { media_type: details.media_type, truncated: details.truncated, total_page_count: details.total_pages, returned_page_count: details.pages.length };
		return { fields: fields({ size_bytes: details.size_bytes, ...media, skill: skill?.skill, skill_resource: skill?.path }) };
	},
} satisfies ToolTelemetry<ReadParams, ToolOutcome<ReadFileSuccess>>;
