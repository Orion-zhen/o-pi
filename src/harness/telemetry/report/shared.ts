import path from "node:path";

import type { CallRecord, Resource } from "../types.ts";
import type { NumericSummary, RateSummary } from "./types.ts";

export function compare(left: string, right: string): number {
	return left.localeCompare(right, "en");
}

export function frequency(values: readonly string[]): Record<string, number> {
	const counts = new Map<string, number>();
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
	return Object.fromEntries([...counts].sort(([left], [right]) => compare(left, right)));
}

export function numericSummary(values: readonly number[]): NumericSummary {
	const samples = values.length;
	const sorted = [...values].sort((left, right) => left - right);
	const min = sorted[0];
	if (min === undefined) return { samples: 0 };
	// 非空数组的最近秩索引始终位于 [0, samples) 内。
	const percentile = (q: number) => sorted[Math.ceil(q * samples) - 1] as number;
	return {
		samples, min, max: percentile(1),
		mean: values.reduce((sum, value) => sum + value, 0) / samples,
		p50: percentile(0.5), p95: percentile(0.95),
	};
}

export function rateSummary(numerator: number, samples: number): RateSummary {
	return { numerator, samples, ...(samples === 0 ? {} : { value: numerator / samples }) };
}

export function ratio(numerator: number, denominator: number): number {
	return denominator === 0 ? 0 : numerator / denominator;
}

export interface RunCalls {
	cwd: string;
	calls: CallRecord[];
}

export function sameBatch(left: CallRecord, right: CallRecord): boolean {
	return left.batch !== undefined && right.batch !== undefined && left.batch.id === right.batch.id;
}

export function withinMillis(left: CallRecord, right: CallRecord, milliseconds: number): boolean {
	return Math.abs(Date.parse(right.at) - Date.parse(left.at)) <= milliseconds;
}

export function resourceKey(resource: Resource, cwd: string): string {
	return resource.kind === "url" ? `url:${resource.value}` : normalizeResource(resource.value, cwd);
}

function normalizeResource(value: string, cwd: string): string {
	return path.normalize(path.isAbsolute(value) ? value : path.resolve(cwd, value));
}
