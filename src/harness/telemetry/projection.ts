import { createHash } from "node:crypto";
import type { Candidate, Fields, FieldValue, Resource, TelemetryFacts } from "./types.ts";

export function fields(values: Record<string, FieldValue | undefined>): Fields {
	const result: Fields = {};
	for (const [key, value] of Object.entries(values)) if (value !== undefined) result[key] = value;
	return result;
}

export function scalar(value: unknown): Exclude<FieldValue, string[]> | undefined {
	if (value === null || typeof value === "string" || typeof value === "boolean") return value;
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function textFields(prefix: string, value: string | undefined): Fields {
	if (value === undefined) return {};
	return { [`${prefix}_chars`]: value.length, [`${prefix}_lines`]: lineCount(value) };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function safeProject(scope: "input" | "result", projector: () => TelemetryFacts): TelemetryFacts {
	try {
		return boundFacts(scope, projector());
	} catch (error) {
		return { fields: { [`telemetry_${scope}_error`]: error instanceof Error ? error.name : "unknown" } };
	}
}

export function mergeFacts(input?: TelemetryFacts, result?: TelemetryFacts): TelemetryFacts {
	if (!input) return result ?? {};
	if (!result) return input;
	const facts = { ...input, ...result };
	if (input.fields && result.fields) facts.fields = { ...input.fields, ...result.fields };
	if (input.targets && result.targets) facts.targets = [...input.targets, ...result.targets];
	if (input.candidates && result.candidates) facts.candidates = [...input.candidates, ...result.candidates];
	return facts;
}

function boundFacts(scope: string, facts: TelemetryFacts): TelemetryFacts {
	let limited = false;
	let invalid = false;
	function take<T>(items: readonly T[], limit: number) {
		if (items.length <= limit) return items;
		limited = true;
		return items.slice(0, limit);
	}
	function text(value: string, limit = 128) {
		if (typeof value !== "string") throw new TypeError("Invalid telemetry string");
		if (value.length <= limit) return value;
		limited = true;
		return `sha256:${sha256(value)}`;
	}
	function resource(item: Resource): Resource {
		return {
			kind: text(item.kind), value: text(item.value, 512),
			...(positiveInteger(item.start_line) && { start_line: item.start_line }),
			...(positiveInteger(item.end_line) && { end_line: item.end_line }),
		};
	}
	function candidate(item: Candidate): Candidate[] {
		if (!positiveInteger(item.rank) || (item.relevance_rank !== undefined && !positiveInteger(item.relevance_rank))
			|| (item.ranking_tier !== undefined && !positiveInteger(item.ranking_tier))
			|| (item.ranking_score !== undefined && !Number.isFinite(item.ranking_score))
			|| (item.ranking_aux_score !== undefined && !Number.isFinite(item.ranking_aux_score))) {
			invalid = true;
			return [];
		}
		return [{
			...resource(item), rank: item.rank, sources: [...new Set(take(item.sources, 12).map(source => text(source)))].sort(),
			...(item.group !== undefined && { group: text(item.group) }),
			...(item.selection !== undefined && { selection: text(item.selection) }),
			...(item.relevance_rank !== undefined && { relevance_rank: item.relevance_rank }),
			...(item.ranking_tier !== undefined && { ranking_tier: item.ranking_tier }),
			...(item.ranking_score !== undefined && { ranking_score: item.ranking_score }),
			...(item.ranking_aux_score !== undefined && { ranking_aux_score: item.ranking_aux_score }),
		}];
	}
	const fields: Fields = {};
	for (const [rawKey, value] of take(Object.entries(facts.fields ?? {}), 48)) {
		const key = text(rawKey);
		if (typeof value === "string" && value.length > 256) {
			Object.assign(fields, textFields(key, value), { [`${key}_sha256`]: sha256(value) });
			limited = true;
		} else if (Array.isArray(value)) {
			fields[key] = take(value, 24).map(item => text(item, 256));
		} else {
			const item = scalar(value);
			if (item === undefined) invalid = true;
			else fields[key] = item;
		}
	}
	const targets = take(facts.targets ?? [], 64).map(resource);
	const candidates = take(facts.candidates ?? [], 64).flatMap(candidate);
	if (invalid) fields[`telemetry_${scope}_error`] = "invalid_projection";
	if (limited) fields[`telemetry_${scope}_limited`] = true;
	return {
		...(Object.keys(fields).length > 0 && { fields }),
		...(targets.length > 0 && { targets }), ...(candidates.length > 0 && { candidates }),
	};
}

function positiveInteger(value: number | undefined): value is number {
	return value !== undefined && Number.isInteger(value) && value > 0;
}

export function lineCount(value: string): number {
	if (value.length === 0) return 0;
	let lines = 1;
	for (let index = 0; index < value.length; index += 1) {
		if (value.charCodeAt(index) === 10) lines += 1;
	}
	return lines;
}

function sha256(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}
