import type { FailedResult } from "../shared/result.ts";

export function formatErrorModelResult(result: FailedResult): string {
	return `<error>\n${escapeXmlText(formatFileError(result))}\n</error>`;
}

function formatFileError({ error }: FailedResult): string {
	const errors = error.code === "EDIT_VALIDATION_FAILED" ? error.errors : [error];
	const body = errors.flatMap(item => [item.message, ...hintLines(item)]);
	const next = new Set(errors.flatMap(item => item.next === undefined ? [] : [item.next]));
	for (const hint of next) body.push(`next: ${hint}`);
	return body.join("\n");
}

function hintLines(error: FailedResult["error"]): string[] {
	if (error.code === "OLD_TEXT_NOT_UNIQUE") {
		return error.details.hints.map(hint => `line ${hint.line} old=${JSON.stringify(hint.old)} new=${JSON.stringify(hint.new)}`);
	}
	if (error.code === "OLD_TEXT_NOT_FOUND") {
		const details = error.details;
		if (details?.reason === "format_drift") return details.candidates.map(c => `line ${c.line} old=${JSON.stringify(c.old)}`);
		if (details?.reason === "anchor_candidates") return details.candidates.map(c => `near line ${c.line} text=${JSON.stringify(c.text)}`);
	}
	return [];
}

export function escapeXmlAttribute(value: string): string {
	return escapeXmlText(value).replace(/"/g, "&quot;");
}

export function escapeXmlText(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
