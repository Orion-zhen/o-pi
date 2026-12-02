import { compile } from "@earendil-works/pi-schema";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type TObject, type TSchema } from "typebox";
import { repairSearchPath, stripPathPrefix } from "./search-path.ts";
import type { RepairFanout, RepairObservation, RepairOperation } from "./types.ts";

type Args = Record<string, unknown>;
export type ToolArguments<T extends TObject> = Parameters<ToolDefinition<T>["execute"]>[1];

export interface RepairOptions {
	singleStringField?: string;
	shape?: "filePath" | "write" | "edit" | "search" | "tasks";
}

interface Prepared {
	args: unknown;
	operations: RepairOperation[];
	fanout?: RepairFanout;
}

export function createPrepareArguments<T extends TObject>(
	name: string, schema: T, options?: RepairOptions, observe?: (event: RepairObservation) => void,
) {
	const valid = compile(schema).check;
	return (rawArgs: unknown): ToolArguments<T> => {
		const prepared: Prepared = valid(rawArgs) ? { args: rawArgs, operations: [] } : repair(rawArgs, schema, options);
		const { args, ...summary } = prepared;
		observe?.({ toolName: name, rawArgs, status: summary.operations.length ? "repaired" : "accepted", ...summary });
		// SDK 在 prepareArguments 返回后才校验参数。
		return args as ToolArguments<T>;
	};
}

function repair(raw: unknown, schema: TObject, options: RepairOptions | undefined): Prepared {
	const operations: RepairOperation[] = [];
	let args: Args;
	if (typeof raw === "string" && options?.singleStringField) {
		args = { [options.singleStringField]: raw };
		operations.push("single_string_to_object");
	} else if (isObject(raw)) {
		args = structuredClone(raw);
	} else {
		return { args: raw, operations };
	}

	const fanout = repairFields(args, options?.shape, operations);
	cleanUnknownFields(schema, args, operations);
	return { args: operations.length ? args : raw, operations, ...(fanout && { fanout }) };
}

function repairFields(args: Args, shape: RepairOptions["shape"], operations: RepairOperation[]): RepairFanout | undefined {
	switch (shape) {
		case "edit":
			repairEdit(args, operations);
			return;
		case "search":
			repairArrayField(args, "path", operations);
			return repairSearchPath(args, operations);
		case "tasks":
			repairArrayField(args, "tasks", operations);
			if (!Array.isArray(args.tasks)) return;
			for (const task of args.tasks) if (isObject(task)) repairPath(task, "cwd", operations);
			return;
		case "write":
			rename(args, "text", "content", "root_alias", operations);
			rename(args, "contents", "content", "root_alias", operations);
			repairPath(args, "path", operations);
			return;
		case "filePath": repairPath(args, "path", operations);
	}
}

function repairEdit(args: Args, operations: RepairOperation[]): void {
	function renameEditFields(entry: Args, operation: "root_alias" | "nested_alias") {
		rename(entry, "oldText", "old", operation, operations);
		rename(entry, "newText", "new", operation, operations);
	}
	renameEditFields(args, "root_alias");
	if (!Object.hasOwn(args, "edits") && typeof args.old === "string" && typeof args.new === "string") {
		args.edits = [{ old: args.old, new: args.new }];
		delete args.old;
		delete args.new;
		operations.push("object_array_from_fields");
	}
	repairArrayField(args, "edits", operations);
	if (Array.isArray(args.edits)) {
		for (const entry of args.edits) if (isObject(entry)) renameEditFields(entry, "nested_alias");
	}
	repairPath(args, "path", operations);
}

function rename(args: Args, from: string, to: string, operation: "root_alias" | "nested_alias", operations: RepairOperation[]): void {
	if (!Object.hasOwn(args, from) || Object.hasOwn(args, to)) return;
	args[to] = args[from];
	delete args[from];
	operations.push(operation);
}

function repairPath(args: Args, key: string, operations: RepairOperation[]): void {
	const value = args[key];
	if (typeof value !== "string") return;
	const path = stripPathPrefix(value);
	if (path === value) return;
	args[key] = path;
	operations.push("strip_path_prefix");
}

function repairArrayField(args: Args, key: "path" | "tasks" | "edits", operations: RepairOperation[]): void {
	const value = args[key];
	if (typeof value === "string" && value.trimStart().startsWith("[")) {
		try { args[key] = JSON.parse(value) as unknown; } catch { return; }
		operations.push("json_string_to_array");
	} else if (key !== "path" && isObject(value)) {
		args[key] = [value];
		operations.push("object_to_array");
	}
}

function cleanUnknownFields(schema: TSchema, value: unknown, operations: RepairOperation[]): void {
	if (Type.IsArray(schema) && Array.isArray(value)) {
		for (const item of value) cleanUnknownFields(schema.items, item, operations);
		return;
	}
	if (!Type.IsObject(schema) || !isObject(value) || schema.required?.some(key => !Object.hasOwn(value, key))) return;
	for (const [key, child] of Object.entries(schema.properties)) cleanUnknownFields(child, value[key], operations);
	if (!("additionalProperties" in schema) || schema.additionalProperties !== false) return;
	for (const key of Object.keys(value)) {
		if (Object.hasOwn(schema.properties, key)) continue;
		delete value[key];
		operations.push("drop_unknown_field");
	}
}

function isObject(value: unknown): value is Args {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
