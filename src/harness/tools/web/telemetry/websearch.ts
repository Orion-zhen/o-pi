import { fields, textFields } from "../../../observability/telemetry/projection.ts";
import type { Candidate, ToolTelemetry } from "../../../observability/telemetry/types.ts";
import type { WebSearchDetails, WebSearchParams, WebSearchSuccessDetails } from "../core/types.ts";

export const webSearchTelemetry = {
	input(params) {
		return { fields: fields({ ...textFields("input_query", params.query), input_limit: params.limit }) };
	},
	result(details) {
		const failure = details.status === "failed" ? details : undefined;
		const attempts = details.status === "progress" ? undefined : details.attempts;
		return {
			fields: fields({
				status: details.status,
				error_code: failure?.error.code,
				provider: failure?.provider,
				providers: details.status === "success" ? details.providers : undefined,
				http_status: failure?.http_status,
				attempt_count: attempts?.length,
				fallback: attempts === undefined ? undefined : attempts.filter((attempt) => attempt.role === "primary").length > 1,
				provider_latencies: attempts?.map((attempt) => `${attempt.provider}:${attempt.duration_ms}`),
				provider_errors: attempts?.flatMap((attempt) => attempt.status === "failed"
					? [`${attempt.provider}:${attempt.error.code}`]
					: []),
			}),
			candidates: details.status === "success" ? webCandidates(details) : [],
		};
	},
} satisfies ToolTelemetry<WebSearchParams, WebSearchDetails>;

function webCandidates(details: WebSearchSuccessDetails): Candidate[] {
	return details.results.map((item, index) => ({
		kind: "url",
		value: item.url,
		rank: index + 1,
		group: "primary",
		sources: [item.provider],
	}));
}
