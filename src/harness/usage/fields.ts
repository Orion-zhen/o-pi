import { isRecord } from "../config/values.ts";
import { UsageRequestError } from "./types.ts";

export const MAX_PROVIDER_ITEMS = 10;
export const MAX_LABEL_LENGTH = 80;
export const SEVEN_DAYS_MINS = 7 * 24 * 60;

export function invalidResponse(): never {
	throw new UsageRequestError("invalid_response");
}

export function requireRecord(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) invalidResponse();
	return value;
}

export function optionalRecord(value: unknown): Record<string, unknown> | undefined {
	return value == null ? undefined : requireRecord(value);
}

export function providerItems(value: unknown): unknown[] {
	if (value == null) return [];
	if (!Array.isArray(value)) invalidResponse();
	return value.slice(0, MAX_PROVIDER_ITEMS);
}

export function optionalNumber(value: unknown): number | undefined {
	if (value == null) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value)) invalidResponse();
	return value;
}

export function requiredPositiveNumber(value: unknown): number {
	const number = optionalNumber(value);
	if (number === undefined || number <= 0) invalidResponse();
	return number;
}

export function clampPercent(value: number): number {
	return Math.max(0, Math.min(100, value));
}

export function optionalPercent(value: unknown): number | undefined {
	const number = optionalNumber(value);
	return number === undefined ? undefined : clampPercent(number);
}

export function requiredPercent(value: unknown): number {
	return optionalPercent(value) ?? invalidResponse();
}

export function optionalDate(value: unknown): Date | undefined {
	if (value == null) return undefined;
	if (typeof value !== "string") invalidResponse();
	const date = new Date(value);
	if (!Number.isFinite(date.getTime())) invalidResponse();
	return date;
}

export function displayString(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "").trim().slice(0, maxLength);
	return clean || undefined;
}

export function windowLabel(durationMins: number): string {
	if (durationMins === SEVEN_DAYS_MINS) return "Week";
	if (durationMins % 1440 === 0) return `Session (${durationMins / 1440}d)`;
	if (durationMins % 60 === 0) return `Session (${durationMins / 60}h)`;
	return `Session (${formatNumber(durationMins)}m)`;
}

export function formatNumber(value: number): string {
	return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}
