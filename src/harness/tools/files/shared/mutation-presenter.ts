import type { LspDiagnosticsSummary as DiagnosticsSummary } from "../../../workspace/lsp/types.ts";
import type { EditSuccess } from "../edit/types.ts";
import type { WriteSuccess } from "../write/types.ts";
import { escapeXmlAttribute, escapeXmlText } from "../output/model-output.ts";

export function formatMutationResult(result: EditSuccess | WriteSuccess): string {
	const tool = result.status === "applied" ? "edit" : "write";
	const attrs = [`path="${escapeXmlAttribute(result.path)}"`];
	if (result.status === "applied") {
		attrs.push(`replacements="${result.replacements}"`);
		if (result.firstChangedLine !== undefined) attrs.push(`first_changed_line="${result.firstChangedLine}"`);
	}
	const tag = `${tool} ${attrs.join(" ")}`;
	const lines = diagnosticLines(result.lsp?.diagnostics);
	return lines.length === 0 ? `<${tag}/>` : [`<${tag}>`, ...lines.map(escapeXmlText), `</${tool}>`].join("\n");
}

export function diagnosticLines(diagnostics: Pick<DiagnosticsSummary, "baseline" | "items" | "related"> | undefined): string[] {
	if (!diagnostics) return [];
	const certainty = diagnostics.baseline === "unknown" ? " (causality uncertain)" : "";
	const lines = diagnostics.items.flatMap((item) => {
		const prefix = item.change === undefined ? item.severity : `${item.change} ${item.severity}`;
		const code = item.code === undefined ? "" : ` (${item.code})`;
		return [
			`${prefix} ${item.line}:${item.column}${certainty}: ${item.message}${code}`,
			...(item.hint === undefined ? [] : [`hint: ${item.hint}`]),
		];
	});
	for (const file of diagnostics.related ?? []) {
		const prefix = file.baseline === "known" ? "new error" : "error (causality uncertain)";
		for (const item of file.items) {
			const code = item.code === undefined ? "" : ` (${item.code})`;
			lines.push(`related ${prefix} ${file.path}:${item.line}:${item.column}: ${item.message}${code}`);
		}
	}
	return lines;
}
