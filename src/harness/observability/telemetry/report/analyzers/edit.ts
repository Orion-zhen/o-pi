import { numericField, numericSummary, resourceKey, type RunCalls } from "../shared.ts";

export function analyzeEdits(runs: readonly RunCalls[]) {
	const editRuns = runs.map(({ cwd, calls }) => ({ cwd, calls: calls.filter(call => call.tool === "edit") }));
	const edits = editRuns.flatMap(run => run.calls);
	return {
		calls: edits.length,
		successful_calls: edits.filter((call) => call.status === "success").length,
		failed_calls: edits.filter((call) => call.status === "error").length,
		no_change_calls: edits.filter((call) => call.fields?.["changed"] === false).length,
		edits_per_call: numericSummary(edits.flatMap((call) => numericField(call, "input_edit_count") ?? [])),
		batches: batchStatistics(editRuns),
	};
}

function editBatches({ calls, cwd }: RunCalls) {
	const parallel = calls.filter(call => call.batch && call.batch.size > 1);
	const grouped = Map.groupBy(parallel, call => call.batch?.id);
	return Array.from(grouped.values(), batch => ({
		batch,
		fileCount: new Set(batch.flatMap(call => (call.targets ?? []).map(target => resourceKey(target, cwd)))).size,
	}));
}

function batchStatistics(runs: readonly RunCalls[]) {
	const batchFacts = runs.flatMap(editBatches);
	let partialFailures = 0;
	let potentialReduction = 0;
	for (const { batch, fileCount } of batchFacts) {
		const successes = batch.filter((call) => call.status === "success").length;
		if (successes > 0 && successes < batch.length) partialFailures += 1;
		if (fileCount > 1) potentialReduction += batch.length - 1;
	}
	return {
		batches: batchFacts.length,
		multi_file_batches: batchFacts.filter((item) => item.fileCount > 1).length,
		partial_failure_batches: partialFailures,
		calls_per_batch: numericSummary(batchFacts.map(({ batch }) => batch.length)),
		files_per_batch: numericSummary(batchFacts.map((item) => item.fileCount)),
		potential_call_reduction: potentialReduction,
	};
}
