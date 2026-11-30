import type { Theme } from "@earendil-works/pi-coding-agent";
import type { LspDiagnosticsSummary as DiagnosticsSummary } from "../../../../harness/lsp/types.ts";
import { diagnosticLines } from "../../../../harness/file-tools/shared/mutation-presenter.ts";
import type { MutationPostProcessProgressDetails } from "../../../../harness/file-tools/pi/progress.ts";

export function formatDiffStats(diff: string): string {
	let added = 0;
	let removed = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
		else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
	}
	return `+${added} -${removed}`;
}

export function formatLspSummary(diagnostics: DiagnosticsSummary | undefined): string {
	if (diagnostics?.related !== undefined && diagnostics.related.length > 0) {
		const count = diagnostics.related.reduce((total, file) => total + file.items.length, 0);
		return `LSP ${diagnostics.file_errors} errors, ${count} related errors`;
	}
	return formatLspStatus(
		diagnostics?.status ?? "unavailable",
		diagnostics?.file_errors ?? 0,
		diagnostics?.file_warnings ?? 0,
	);
}

export function formatMutationPostProcessSummary(progress: MutationPostProcessProgressDetails): string {
	return progress.lsp.status === "pending"
		? "LSP pending"
		: progress.lsp.status === "running"
			? "LSP checking"
			: formatLspStatus(progress.lsp.status, progress.lsp.errors, progress.lsp.warnings);
}

export function formatLspDiagnostics(
	diagnostics: DiagnosticsSummary | undefined,
	theme: Pick<Theme, "fg">,
): string | undefined {
	const lines = diagnosticLines(diagnostics).map((line) => theme.fg("toolOutput", line));
	return lines.length === 0 ? undefined : lines.join("\n");
}

function formatLspStatus(status: DiagnosticsSummary["status"], errors: number, warnings: number): string {
	if (status === "clean") return "";
	if (status === "errors") return `LSP ${errors} errors`;
	if (status === "warnings") return `LSP ${warnings} warnings`;
	return `LSP ${status}`;
}
