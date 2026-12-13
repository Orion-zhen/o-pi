import { arr, bool, int, lit, map, nul, num, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";

const text = str();
const positive = int({ minimum: 1 });
const nonNegativeInt = int({ minimum: 0 });
const nonNegative = num({ minimum: 0 });
const field = union([text, num(), bool(), nul(), arr(text)]);
const resource = { kind: text, value: text, start_line: opt(positive), end_line: opt(positive) };
const target = obj(resource);
const candidate = obj({
	...resource, rank: positive, group: opt(text), sources: arr(text),
	// 选择前的名次和层级越小越强。连续分数只在同一算法内比较。
	relevance_rank: opt(positive), ranking_tier: opt(positive), ranking_score: opt(num()),
	ranking_aux_score: opt(num()), selection: opt(text),
});
const facts = { fields: opt(map(field)), targets: opt(arr(target)), candidates: opt(arr(candidate)) };

export type FieldValue = Static<typeof field>;
export type Fields = Record<string, FieldValue>;
export type Resource = Static<typeof target>;
export type Candidate = Static<typeof candidate>;
export type TelemetryFacts = Pick<CallRecord, keyof typeof facts>;

export interface ToolTelemetry<TParams, TDetails> {
	input?(params: TParams): TelemetryFacts;
	result?(details: TDetails): TelemetryFacts;
}

const git = union([
	obj({ root: text, commit: text, dirty: lit(false) }),
	obj({ root: text, commit: text, dirty: lit(true), dirty_diff_hash: text }),
]);
const batch = obj({ id: text, size: positive, index: nonNegativeInt });
const model = obj({ provider: text, id: text });
const repairOperations = [
	"single_string_to_object", "root_alias", "object_array_from_fields", "json_string_to_array", "object_to_array",
	"nested_alias", "strip_path_prefix", "scalar_to_array", "split_path_list", "drop_unknown_field",
] as const;
const repair = obj({
	status: oneOf(["accepted", "repaired"]), operations: arr(oneOf(repairOperations)),
	fanout: opt(obj({ field: text, count: positive, separator: oneOf(["scalar", "comma", "whitespace", "newline", "mixed"]) })),
});
type Repair = Static<typeof repair>;
export type RepairOperation = Repair["operations"][number];
export type RepairFanout = NonNullable<Repair["fanout"]> & { field: "path" };
export type RepairObservation = {
	toolName: string;
	rawArgs: unknown;
	status: Repair["status"];
	operations: readonly RepairOperation[];
	fanout?: RepairFanout;
};

const base = { run_id: text, at: text };
const run = obj({
	...base, type: lit("run"), session_id: text, reason: oneOf(["startup", "reload", "new", "resume", "fork"]), cwd: text, git: opt(git),
});
const call = obj({
	...base, ...facts, type: lit("call"), call_id: text, parent_call_id: opt(text), call_index: nonNegativeInt, turn_index: opt(nonNegativeInt),
	tool: text, model: opt(model), selected_model: opt(model), thinking: opt(text),
	started_at: text, ended_at: text, duration_ms: opt(nonNegative), status: oneOf(["success", "error"]),
	error: opt(obj({ code: opt(text) })), output_chars: nonNegativeInt, output_lines: nonNegativeInt,
	truncated: opt(bool()), repair: opt(repair), batch: opt(batch),
});
export const recordSchema = union([run, call]);
export type GitRevision = Static<typeof git>;
export type CallBatch = Static<typeof batch>;
export type RunRecord = Static<typeof run>;
export type CallRecord = Static<typeof call>;
export type TelemetryRecord = RunRecord | CallRecord;
