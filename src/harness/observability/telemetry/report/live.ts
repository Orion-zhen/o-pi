import type { TelemetryServiceSnapshot } from "../service.ts";
import { collectTelemetry } from "./aggregate.ts";
import { collectCandidateObservations } from "./analyzers/candidate-observations.ts";
import { summarizeLiveCandidates } from "./analyzers/candidate-ranking.ts";
import { analyzeEdits } from "./analyzers/edit.ts";
import { summarizeLiveGrep } from "./analyzers/grep.ts";
import { summarizeLiveSearch } from "./analyzers/search-effectiveness.ts";

export function createLiveTelemetryReport({ records, ...snapshot }: TelemetryServiceSnapshot) {
	const { calls, tools, modelRuns, modelCalls } = collectTelemetry(records);
	const observed = collectCandidateObservations(modelRuns, "live");
	return {
		...snapshot,
		report: {
			metadata: { generated_at: new Date().toISOString(), parsed_records: records.length },
			inventory: { calls, tools: tools.length },
			tools: tools.map(tool => tool.summary),
			edit: analyzeEdits(modelRuns),
			grep: summarizeLiveGrep(modelCalls, observed),
			search_effectiveness: summarizeLiveSearch(modelCalls, observed),
			candidate_ranking: summarizeLiveCandidates(observed),
		},
	};
}
