import { formatSearchNavigation } from "../shared/search-navigation.ts";
import type { GrepDisplayLine, GrepRegion, GrepSkippedFiles, GrepSuccess } from "./types.ts";

const RELATED_MARKER = " [not match, related]";

export function formatCompactGrepResult(result: GrepSuccess): string {
	const lines = [grepOpenTag(result)];
	if (result.scope_errors !== undefined && result.scope_errors.length > 0) {
		const shown = result.scope_errors.slice(0, 2).map(({ path, error }) => `${compactPath(path)}:${error.code}`).join(",");
		const omitted = result.scope_errors.length - 2;
		lines.push(`partial; scope_errors=${shown}${omitted > 0 ? `,+${omitted}` : ""}`);
	}
	if (result.regions.length === 0) {
		lines.push("none");
	} else {
		appendRenderedRegions(lines, result.regions);
	}
	const omitted = Math.max(0, result.total_candidates - result.returned_regions);
	if (omitted > 0) lines.push(`+${omitted} lower-ranked omitted`);
	if (result.stats.skipped_files !== undefined) lines.push(`skipped: ${formatSkipped(result.stats.skipped_files)}`);
	if (result.regions.length === 0) {
		lines.push(`searched=${result.stats.searched_files}; skipped=${skippedCount(result.stats.skipped_files)}`);
		if (result.truncated_by.length === 0) lines.push("next: refine query/path/glob");
	}
	if (result.truncated_by.length > 0) lines.push(...formatSearchNavigation(result.navigation));
	lines.push("</grep>");
	return lines.join("\n");
}

function appendRenderedRegions(output: string[], regions: readonly GrepRegion[]): void {
	let index = 0;
	while (index < regions.length) {
		const region = regions[index];
		if (region === undefined) break;
		if (region.kind !== "text") {
			output.push(renderRegion(region));
			index += 1;
			continue;
		}
		const grouped = [region];
		let nextIndex = index + 1;
		while (nextIndex < regions.length) {
			const next = regions[nextIndex];
			if (next === undefined || !sameTextDisplayGroup(region, next)) break;
			grouped.push(next);
			nextIndex += 1;
		}
		output.push(grouped.length === 1 ? renderRegion(region) : renderTextRegionGroup(region, grouped));
		index = nextIndex;
	}
}

function sameTextDisplayGroup(left: GrepRegion, right: GrepRegion): boolean {
	return right.kind === "text"
		&& left.path === right.path
		&& left.query_match === right.query_match
		&& left.matched_by.join("\0") === right.matched_by.join("\0");
}

function renderTextRegionGroup(first: GrepRegion, regions: readonly GrepRegion[]): string {
	const related = first.query_match === "semantic" ? RELATED_MARKER : "";
	const lines = [`${first.path}${related}:`];
	for (const region of regions) {
		const display = region.display_lines?.[0];
		lines.push(display === undefined
			? `  ${region.start_line}:`
			: `  ${display.line}: ${display.text}`);
	}
	return lines.join("\n");
}

function renderRegion(region: GrepRegion): string {
	const displayLines = region.display_lines ?? [];
	if (region.kind === "text") {
		const display = displayLines[0];
		if (display === undefined) {
			const related = region.query_match === "semantic" ? RELATED_MARKER : "";
			return `${region.path}:${region.start_line}${related}:`;
		}
		return display.type === "match"
			? `${region.path}:${display.line}: ${display.text}`
			: `${region.path}:${display.line}${RELATED_MARKER}: ${display.text}`;
	}
	const range = `${region.path}:${region.start_line}${region.end_line === region.start_line ? "" : `-${region.end_line}`}`;
	const symbol = region.symbol !== undefined ? ` ${metadataValue(region.symbol)}`
		: region.enclosing_symbol === undefined ? "" : ` in ${metadataValue(region.enclosing_symbol)}`;
	const related = region.query_match === "semantic" ? RELATED_MARKER : "";
	const lines = [`${range}${symbol}${related}`];
	const context = region.context ?? region.declaration;
	if (context !== undefined) lines.push(`  ${context}`);
	if (region.query_match === "verified") appendMatchingLines(lines, displayLines, region.match_lines?.length ?? 0);
	else appendEvidenceLines(lines, displayLines);
	for (const location of region.navigation ?? []) {
		lines.push(`  ${location.kind}${location.ambiguous === true ? "?" : ""}: ${location.path}:${location.line}:${location.column}`);
	}
	return lines.join("\n");
}

function appendMatchingLines(output: string[], displayLines: readonly GrepDisplayLine[], total: number): void {
	const matches = displayLines.filter((line) => line.type === "match");
	for (const line of matches) output.push(`  ${line.line}: ${line.text}`);
	const omitted = Math.max(0, total - matches.length);
	if (omitted > 0) output.push(`  +${omitted} match lines`);
}

function appendEvidenceLines(output: string[], displayLines: readonly GrepDisplayLine[]): void {
	const evidence = displayLines.filter((line) => line.type === "evidence");
	for (const line of evidence) output.push(`  ${line.line}: ${line.text}`);
}

function formatSkipped(skipped: GrepSkippedFiles): string {
	const parts: string[] = [];
	if (skipped.binary !== undefined) parts.push(`${skipped.binary} binary`);
	if (skipped.invalid_utf8 !== undefined) parts.push(`${skipped.invalid_utf8} invalid_utf8`);
	if (skipped.access_denied !== undefined) parts.push(`${skipped.access_denied} access_denied`);
	if (skipped.too_large !== undefined) parts.push(`${skipped.too_large} too_large`);
	if (skipped.changed !== undefined) parts.push(`${skipped.changed} changed`);
	return parts.join(", ");
}

function skippedCount(skipped: GrepSkippedFiles | undefined): number {
	return skipped === undefined ? 0 : Object.values(skipped).reduce((sum, count) => sum + (count ?? 0), 0);
}

function grepOpenTag(result: Pick<GrepSuccess, "truncated_by">): string {
	return result.truncated_by.length === 0 ? "<grep>" : `<grep truncated="${result.truncated_by.join(",")}">`;
}

function compactPath(value: string): string {
	const characters = [...value];
	if (characters.length <= 32) return value;
	return `...${characters.slice(-29).join("")}`;
}

function metadataValue(value: string): string {
	return value.replace(/[;\]\r\n]/gu, " ").trim();
}
