import type { CallRecord } from "../../types.ts";
import { resourceKey } from "../shared.ts";
import type { CandidateAttribution, CandidateObservation } from "./candidate-observations.ts";

/** 每个文件及搜索调用只保留最近的读取，修改时直接关联。 */
export function markReadThenMutationProductive(calls: readonly CallRecord[], attributions: CandidateAttribution[], cwd: string): void {
	const byConsumer = new Map(attributions.map((item) => [item.consumer, item]));
	const byFile = new Map<string, CandidateAttribution>();
	const byCandidate = new Map<CandidateObservation, CandidateAttribution>();
	const inspections: CandidateAttribution[] = [];
	let index: number | undefined;
	for (const call of calls) {
		// 同一序号的读取不能算作修改之前的读取。
		if (call.call_index !== index) {
			for (const item of inspections) {
				keepLatest(byCandidate, item.file, item);
				keepLatest(byFile, item.file.candidate.file_key, item);
			}
			inspections.length = 0;
			index = call.call_index;
		}
		const direct = byConsumer.get(call);
		if (direct?.inspection) inspections.push(direct);
		if (call.status !== "success" || (call.tool !== "edit" && call.tool !== "write")) continue;
		let selected = direct === undefined ? undefined : byCandidate.get(direct.file);
		if (direct === undefined) {
			for (const target of call.targets ?? []) {
				const candidate = byFile.get(resourceKey(target, cwd));
				if (candidate !== undefined && (selected === undefined || candidate.consumer.call_index > selected.consumer.call_index)) selected = candidate;
			}
		}
		if (selected !== undefined) selected.productive = true;
	}
}

function keepLatest<Key>(values: Map<Key, CandidateAttribution>, key: Key, value: CandidateAttribution): void {
	const current = values.get(key);
	if (current === undefined || current.consumer.call_index < value.consumer.call_index) values.set(key, value);
}
