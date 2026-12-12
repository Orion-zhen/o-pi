export const repairOperations = [
	"single_string_to_object", "root_alias", "object_array_from_fields", "json_string_to_array", "object_to_array",
	"nested_alias", "strip_path_prefix", "scalar_to_array", "split_path_list", "drop_unknown_field",
] as const;
export type RepairOperation = typeof repairOperations[number];

export interface RepairFanout {
	field: "path";
	count: number;
	separator: "scalar" | "comma" | "whitespace" | "newline" | "mixed";
}

export interface RepairObservation {
	toolName: string;
	rawArgs: unknown;
	status: "accepted" | "repaired";
	operations: readonly RepairOperation[];
	fanout?: RepairFanout;
}
