import { escapeXmlAttribute, formatMutationResult } from "../shared/mutation-presenter.ts";
import type { WriteSuccess } from "./types.ts";

export function formatWriteModelResult(result: WriteSuccess): string {
	const attrs = [`path="${escapeXmlAttribute(result.path)}"`];
	return formatMutationResult("write", attrs, result.lsp?.diagnostics);
}
