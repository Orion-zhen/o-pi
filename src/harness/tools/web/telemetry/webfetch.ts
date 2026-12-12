import { fields, textFields } from "../../../observability/telemetry/projection.ts";
import type { ToolTelemetry } from "../../../observability/telemetry/types.ts";
import type { WebFetchDetails, WebFetchParams } from "../core/types.ts";

export const webFetchTelemetry = {
	input(params) {
		return {
			fields: fields({
				input_mode: params.mode,
				...textFields("input_find", params.find),
				input_offset: params.offset,
				input_pages: params.pages,
			}),
			targets: [{ kind: "url", value: params.url }],
		};
	},
	result(details) {
		const success = details.status === "success" ? details : undefined;
		return { fields: fields({
			status: details.status,
			error_code: details.status === "failed" ? details.error.code : undefined,
			http_status: details.http_status,
			truncated: success?.range.has_more,
			format: success?.format,
			total_chars: success?.total_chars,
			find_matches: success?.range.kind === "find" ? success.range.matches : undefined,
		}) };
	},
} satisfies ToolTelemetry<WebFetchParams, WebFetchDetails>;
