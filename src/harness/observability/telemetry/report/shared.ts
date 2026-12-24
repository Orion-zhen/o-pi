import path from "node:path";

import type { CallRecord, Resource } from "../types.ts";
import type { NumericSummary, RateSummary } from "./types.ts";

export function compare(left: string, right: string): number {
	return left.localeCompare(right, "en");
}

export function summarizeGroups<T, R>(
	groups: ReadonlyMap<string | undefined, T[]>,
	summarize: (items: T[], name: string) => R,
): Record<string, R> {
	const entries: [string, R][] = [];
	for (const [name, items] of groups) {
		if (name !== undefined) entries.push([name, summarize(items, name)]);
	}
	return Object.fromEntries(entries.sort(([a], [b]) => compare(a, b)));
}

export function callKey(call: CallRecord): string {
	return `${call.run_id}\0${call.call_id}`;
}

export function numericField(call: CallRecord, key: string): number | undefined {
	const value = call.fields?.[key];
	return typeof value === "number" ? value : undefined;
}

export function countField(call: CallRecord, key: string): number | undefined {
	const value = numericField(call, key);
	return value !== undefined && value >= 0 ? value : undefined;
}

export function observedCounts(calls: readonly CallRecord[], key: string): number[] {
	return calls.flatMap(call => countField(call, key) ?? []);
}

export function frequency(values: readonly string[]): Record<string, number> {
	const counts = new Map<string, number>();
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
	return Object.fromEntries([...counts].sort(([left], [right]) => compare(left, right)));
}

export function meanSummary(values: readonly number[]): { mean?: number } {
	return values.length ? { mean: values.reduce((sum, value) => sum + value, 0) / values.length } : {};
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
		...meanSummary(values),
		p50: percentile(0.5), p95: percentile(0.95),
	};
}

export function rateSummary(numerator: number, samples: number): RateSummary {
	return { numerator, samples, ...(samples === 0 ? {} : { value: numerator / samples }) };
}

export function matchingRate<T>(items: readonly T[], matches: (item: T) => boolean): RateSummary {
	return rateSummary(items.filter(matches).length, items.length);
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
