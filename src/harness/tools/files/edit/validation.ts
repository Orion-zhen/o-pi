import type { FileToolError, ToolOutcome } from "../shared/result.ts";
import { buildEditMatchHints, buildEditNotFoundRecovery } from "./hints.ts";
import { findAll } from "./matches.ts";
import type { EditReplacement } from "./types.ts";

export interface EditMatch {
	readonly index: number;
	readonly start: number;
	readonly end: number;
	readonly replacement: EditReplacement;
}

export function validateReplacements(
	original: string,
	edits: readonly EditReplacement[],
	path: string,
): ToolOutcome<readonly EditMatch[]> {
	const text = original.replaceAll("\r\n", "\n");
	const replacements = edits.map(edit => ({ ...edit, old: edit.old.replaceAll("\r\n", "\n") }));
	const matches: EditMatch[] = [];
	const errors: FileToolError[] = [];
	for (const [index, replacement] of replacements.entries()) {
		const starts = findAll(text, replacement.old);
		if (starts.length === 0) {
			errors.push(describeMissing(original, text, replacement.old, replacements.slice(0, index), path, index));
		} else if (starts.length > 1 && replacement.replace_all !== true) {
			errors.push({
				code: "OLD_TEXT_NOT_UNIQUE", path, edit_index: index,
				message: `edits[${index}].old matched multiple locations.`,
				next: "Retry with one old/new pair, or use replace_all for every occurrence.",
				details: { matches: starts.length, hints: buildEditMatchHints(text, replacement.old, replacement.new, starts) },
			});
		} else for (const start of starts) matches.push({ index, start, end: start + replacement.old.length, replacement });
	}
	matches.sort((left, right) => left.start - right.start || left.index - right.index);
	const active = new Set<EditMatch>();
	const reportedPairs = new Set<string>();
	for (const match of matches) {
		for (const previous of active) {
			if (previous.end <= match.start) {
				active.delete(previous);
				continue;
			}
			const key = `${Math.min(previous.index, match.index)}:${Math.max(previous.index, match.index)}`;
			if (reportedPairs.has(key)) continue;
			reportedPairs.add(key);
			errors.push({
				code: "OVERLAPPING_REPLACEMENTS", path, edit_index: match.index,
				message: `edits[${previous.index}] and edits[${match.index}] overlap.`,
				next: "Merge overlapping replacements against the original content.",
				details: { previous_edit_index: previous.index },
			});
		}
		active.add(match);
	}
	const [first] = errors;
	if (!first) return text === original ? matches : originalOffsets(original, matches);
	if (errors.length === 1) return { status: "failed", error: first };
	return { status: "failed", error: { code: "EDIT_VALIDATION_FAILED", message: "No changes applied.", path, errors } };
}

/** 匹配已按位置排序且互不重叠，顺序补回 CRLF 中的 CR。 */
function originalOffsets(original: string, matches: readonly EditMatch[]): EditMatch[] {
	let removed = 0;
	let next = original.indexOf("\r\n");
	function offset(position: number): number {
		while (next !== -1 && next < position + removed) {
			removed += 1;
			next = original.indexOf("\r\n", next + 2);
		}
		return position + removed;
	}
	return matches.map(match => ({ ...match, start: offset(match.start), end: offset(match.end) }));
}

function describeMissing(
	original: string,
	text: string,
	old: string,
	previous: readonly EditReplacement[],
	path: string,
	index: number,
): FileToolError {
	const recovery = buildEditNotFoundRecovery(original, text, old, previous);
	const base = { code: "OLD_TEXT_NOT_FOUND", path, edit_index: index } as const;
	switch (recovery.kind) {
		case "dependent":
			return {
				...base,
				message: `edits[${index}].old is absent from the original file, but appears after edits[${recovery.afterEditIndex}].`,
				next: `Rewrite edits[${index}] against the original content, or merge the dependent changes into one replacement.`,
				details: { reason: "dependent_edit", after_edit_index: recovery.afterEditIndex },
			};
		case "format":
			return {
				...base,
				message: `edits[${index}].old was not found exactly. One formatting-equivalent candidate exists.`,
				next: "Retry with the candidate old text, adapting new if needed.",
				details: { reason: "format_drift", candidates: [recovery.candidate] },
			};
		case "anchors":
			return {
				...base,
				message: `edits[${index}].old was not found in the original file.`,
				next: `Rewrite edits[${index}].old using a matching candidate, or read the file if none is correct.`,
				details: { reason: "anchor_candidates", candidates: recovery.candidates },
			};
		case "none":
			return {
				...base,
				message: `edits[${index}].old was not found in the original file.`,
				next: "Refine your edit and try again.",
			};
	}
}
