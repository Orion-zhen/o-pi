import type { CallRecord } from "../../types.ts";
import { numericSummary, resourceKey, type RunCalls } from "../shared.ts";
import type { EditBatchStatistics, EditReport } from "../types.ts";

export function analyzeEdits(runs: readonly RunCalls[]): EditReport {
	const editRuns = runs.map(({ cwd, calls }) => ({ cwd, calls: calls.filter(call => call.tool === "edit") }));
	const edits = editRuns.flatMap(run => run.calls);
	return {
		calls: edits.length,
		successful_calls: edits.filter((call) => call.status === "success").length,
		failed_calls: edits.filter((call) => call.status === "error").length,
		no_change_calls: edits.filter((call) => call.fields?.["changed"] === false).length,
		edits_per_call: numericSummary(edits.flatMap((call) => number(call.fields?.["input_edit_count"]) ?? [])),
		batches: batchStatistics(editRuns),
	};
}

function editBatches({ calls, cwd }: RunCalls) {
	const grouped = new Map<string, CallRecord[]>();
	for (const call of calls) {
		if (call.batch === undefined || call.batch.size <= 1) continue;
		const key = call.batch.id;
		const values = grouped.get(key);
		if (values === undefined) grouped.set(key, [call]);
		else values.push(call);
	}
	return Array.from(grouped.values(), batch => ({
		batch,
		fileCount: new Set(batch.flatMap(call => (call.targets ?? []).map(target => resourceKey(target, cwd)))).size,
	}));
}

function batchStatistics(runs: readonly RunCalls[]): EditBatchStatistics {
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

function number(value: unknown): number | undefined {
	return typeof value === "number" ? value : undefined;
}
