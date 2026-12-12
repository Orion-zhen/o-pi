import { escapeXmlAttribute, formatMutationResult } from "../shared/mutation-presenter.ts";
import type { EditSuccess } from "./types.ts";

export function formatEditModelResult(result: EditSuccess): string {
	const attrs = [
		`path="${escapeXmlAttribute(result.path)}"`,
		`replacements="${result.replacements}"`,
	];
	if (result.firstChangedLine !== undefined) attrs.push(`first_changed_line="${result.firstChangedLine}"`);
	return formatMutationResult("edit", attrs, result.lsp?.diagnostics);
}
