import type { Theme } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatToolCard } from "../../../components/tool-card.ts";
import { compactWhitespace } from "../../../components/text.ts";
import { isPlainRecord } from "../../../../harness/file-tools/pi/guards.ts";

export const scopeErrorsField = Type.Optional(Type.Array(Type.Object({ path: Type.String(), error: Type.Object({ code: Type.String() }) })));

function isFailedDetails(value: unknown): value is { status: "failed"; error: Record<string, unknown> & { code: string; message: string } } {
	return isPlainRecord(value) && value.status === "failed" && isPlainRecord(value.error)
		&& typeof value.error.code === "string" && typeof value.error.message === "string";
}

export function formatFailureCard(
	tool: string,
	target: string,
	details: unknown,
	args: unknown,
	expanded: boolean,
	theme: Pick<Theme, "fg" | "bold">,
): string | undefined {
	if (!isFailedDetails(details)) return undefined;
	const { error } = details;
	const header = formatToolCard({
		tool, status: "error", target: tool === "ls" && typeof error.path === "string" && error.path ? error.path : target,
		summary: `${error.code}: ${error.message}`,
	}, theme);
	if (!expanded) return header;
	const rows: Array<[string, unknown]> = [
		["Call", args === undefined ? undefined : JSON.stringify(args)],
		["Error", error.code],
		["Message", error.message],
		["Path", error.path],
		["Edit", error.edit_index],
		["Expected", error.expected],
		["Actual", error.actual],
		["Next", error.next],
		["Details", error.details === undefined ? undefined : JSON.stringify(error.details)],
		["Errors", error.errors === undefined ? undefined : JSON.stringify(error.errors)],
	];
	return [
		header,
		"",
		...rows
			.filter(([, value]) => value !== undefined)
			.map(([label, value]) => theme.fg("toolOutput", `${label} ${compactWhitespace(String(value))}`)),
	].join("\n");
}

export function pathArgs(value: unknown): string[] {
	if (Array.isArray(value)) {
		const paths = value.filter((item): item is string => typeof item === "string" && item.length > 0);
		return paths.length > 0 ? paths : ["."];
	}
	return typeof value === "string" && value.length > 0 ? [value] : ["."];
}

export function displayToolPath(rawPath: string | null, cwd: string): string {
	if (rawPath === null || rawPath.length === 0) return "?";
	const normalizedCwd = cwd.replace(/\\/g, "/");
	const normalizedPath = rawPath.replace(/\\/g, "/");
	return normalizedPath.startsWith(`${normalizedCwd}/`) ? normalizedPath.slice(normalizedCwd.length + 1) : rawPath;
}

export function stringArg(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}
