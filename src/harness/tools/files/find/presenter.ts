import { formatSearchNavigation } from "../shared/search-navigation.ts";
import type { FindDetails, FindMatch, FindScopeError } from "./types.ts";

export function formatFindResult(input: FindDetails): string {
	const lines: string[] = [];
	if (input.truncated_by.length > 0) {
		lines.push(`matched=${input.total_matches} selected=${input.matches.length}; truncated=${input.truncated_by.join(",")}`);
	}
	const warning = scopeWarning(input.scope_errors);
	if (warning !== undefined) lines.push(warning);
	if (input.total_matches === 0) {
		lines.push("none", `searched=${input.total_candidates}; ignored=${input.stats.ignored_entries}; skipped=${input.stats.skipped_entries}`);
		if (input.truncated_by.length === 0) lines.push("next: refine query/path/glob");
	} else {
		lines.push(...input.matches.map(formatMatch));
	}
	if (input.navigation) lines.push(...formatSearchNavigation(input.navigation));

	return lines.join("\n");
}

function scopeWarning(errors: readonly FindScopeError[] | undefined): string | undefined {
	if (errors === undefined || errors.length === 0) return undefined;
	return `partial; scope_errors=${errors.map(({ path, error }) => `${path}:${error.code}`).join(",")}`;
}

function formatMatch(match: FindMatch): string {
	return match.kind === "directory" ? `${match.path}/` : match.path;
}
