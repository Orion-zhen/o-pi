import type { RepairFanout, RepairOperation } from "../../observability/telemetry/types.ts";

type Separator = RepairFanout["separator"];
const MAX_PATHS = 32;

export function stripPathPrefix(path: string): string {
	return path.startsWith("@") && path.length > 1 ? path.slice(1) : path;
}

export function repairSearchPath(args: Record<string, unknown>, operations: RepairOperation[]): RepairFanout | undefined {
	const { path } = args;
	if (typeof path === "string") {
		const parsed = parsePathList(path);
		if (!parsed) return;
		const { paths, separator } = parsed;
		operations.push(paths.some(token => token !== paths[0]) ? "split_path_list" : "scalar_to_array");
		const unique = normalizePaths(paths, operations);
		args.path = unique;
		return { field: "path", count: unique.length, separator };
	}
	if (Array.isArray(path) && path.every(item => typeof item === "string")) args.path = normalizePaths(path, operations);
}

function normalizePaths(paths: string[], operations: RepairOperation[]): string[] {
	const normalized = paths.map(stripPathPrefix);
	if (normalized.some((path, i) => path !== paths[i])) operations.push("strip_path_prefix");
	return [...new Set(normalized)];
}

function parsePathList(value: string): { paths: string[]; separator: Separator } | undefined {
	const text = value.trim();
	const paths: string[] = [];
	let separator: Separator = "scalar";
	let i = 0;
	while (i < text.length) {
		if (paths.length === MAX_PATHS) return;
		let token = "";
		let quote = "";
		while (i < text.length) {
			const ch = text.charAt(i);
			if (!quote && /[\s,]/u.test(ch)) break;
			i++;
			if (!quote && (ch === '"' || ch === "'")) quote = ch;
			else if (ch === quote) quote = "";
			else if (quote && ch === "\\" && (text.charAt(i) === quote || text.charAt(i) === "\\")) token += text.charAt(i++);
			else token += ch;
		}
		if (quote || !token) return;
		paths.push(token);
		if (i === text.length) break;

		const start = i;
		while (i < text.length && /[\s,]/u.test(text.charAt(i))) i++;
		const gap = text.slice(start, i);
		if (i === text.length || /,\s*,/u.test(gap)) return;
		const next = gapSeparator(gap);
		separator = separator === "scalar" || separator === next ? next : "mixed";
	}
	if (paths.length) return { paths, separator };
}

function gapSeparator(gap: string): Separator {
	const newline = /[\r\n]/u.test(gap);
	if (gap.includes(",")) return newline ? "mixed" : "comma";
	return newline ? "newline" : "whitespace";
}
