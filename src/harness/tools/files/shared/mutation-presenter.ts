import type { LspDiagnosticsSummary as DiagnosticsSummary } from "../../../workspace/lsp/types.ts";

export function formatMutationResult(
	tool: "edit" | "write",
	attrs: readonly string[],
	diagnostics: DiagnosticsSummary | undefined,
): string {
	const tag = `${tool} ${attrs.join(" ")}`;
	const lines = diagnosticLines(diagnostics);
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

export function escapeXmlAttribute(value: string): string {
	return escapeXmlText(value).replace(/"/g, "&quot;");
}

function escapeXmlText(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
