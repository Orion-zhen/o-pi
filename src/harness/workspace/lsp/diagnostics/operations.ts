import type { LspClient } from "../client/client.ts";
import type { LspSaveReceipt } from "../client/diagnostics.ts";
import { finishBatch, type LspMutationInput } from "../file-operations.ts";
import type { LspWorkspace } from "../manager/workspace.ts";
import { fileUriToPath, workspaceRelativePath } from "../protocol/uri.ts";
import type { LspClientDocumentContext, LspDiagnosticsSummary, LspErrorDiagnostic } from "../types.ts";
import { emptySummary, summarizeDiagnostics, type DiagnosticsLedger } from "./ledger.ts";
import { relatedDiagnostics } from "./related.ts";

interface RoutedWrite {
	baseline: LspMutationInput["baseline"];
	changedRanges: LspMutationInput["changedRanges"];
	client: LspClient;
	document: LspClientDocumentContext;
}

export async function collectWriteDiagnostics(workspace: LspWorkspace, writes: ReadonlyMap<string, LspMutationInput>) {
	const results = new Map<string, LspDiagnosticsSummary>();
	const routed: RoutedWrite[] = [];
	for (const [uri, write] of writes) {
		const route = workspace.routeForFile(write.filePath);
		if (!route) {
			results.set(uri, emptySummary("unavailable"));
			continue;
		}
		const baseline = write.baseline;
		routed.push({
			document: { uri, text: write.content, languageId: route.languageId }, client: workspace.client(route.server),
			changedRanges: write.changedRanges,
			baseline: baseline?.serverId === route.server.id ? baseline : undefined,
		});
	}

	await finishBatch(Array.from(Map.groupBy(routed, item => item.client), async ([client, group]) => {
		const documents = group.map(item => item.document);
		const saved = await client.saveAndCollectDiagnosticsBatch(documents);
		const summaries = await finishBatch(group.map(async write => {
			const receipt = saved.get(write.document.uri);
			const summary = await summarizeWrite(workspace.diagnostics, write, receipt);
			results.set(write.document.uri, summary);
			return { write, summary, receipt };
		}));
		const excluded = new Set(documents.map(document => document.uri));
		for (const { write, summary, receipt } of summaries) {
			const result = receipt?.result;
			if (result?.kind !== "pull" || !result.related || summary.status === "timeout") continue;
			const current = result.related.filter(report => workspace.diagnostics.revision(report.serverId, report.uri) === report.revision);
			const related = relatedDiagnostics(workspace, current, write.baseline?.related ?? [], excluded);
			if (related.length) summary.related = related;
		}
		const hintDeadline = Date.now() + 300;
		for (const { write, summary, receipt } of summaries) {
			if (!receipt) continue;
			const deadline = Math.min(hintDeadline, receipt.deadline);
			if (Date.now() >= deadline) break;
			const errors = summary.items.filter((item): item is LspErrorDiagnostic => item.severity === "error" && item.change !== "existing");
			if (!errors.length) continue;
			const hints = await client.diagnosticHints(write.document, errors, deadline);
			for (const [index, item] of errors.entries()) {
				const hint = hints[index];
				if (hint !== undefined) item.hint = hint;
			}
		}
	}));
	return results;
}

async function summarizeWrite(ledger: DiagnosticsLedger, write: RoutedWrite, receipt: LspSaveReceipt | undefined) {
	const { uri } = write.document;
	const serverId = write.client.server.id;
	const before = write.baseline?.file;
	const baseline = before?.uri === uri ? before : undefined;
	if (!receipt || receipt.result.kind === "unavailable") return emptySummary("unavailable", baseline ? "known" : "unknown");
	const { result, capturedRevision } = receipt;
	let snapshot;
	if (result.kind === "publish") {
		snapshot = await ledger.waitForNewer(serverId, uri, capturedRevision, receipt.deadline);
	} else {
		const current = ledger.snapshot(serverId, uri);
		snapshot = result.snapshot ?? (current && current.revision > capturedRevision ? current : undefined);
	}
	return snapshot ? summarizeDiagnostics(snapshot, baseline, write.changedRanges) : emptySummary("timeout", baseline ? "known" : "unknown");
}

export function knownDiagnostics(workspace: LspWorkspace, filePath?: string) {
	return workspace.diagnostics.all().flatMap(entry => {
		const absolute = fileUriToPath(entry.uri);
		if (absolute === undefined) return [];
		const relative = workspaceRelativePath(workspace.root, absolute);
		if (relative === undefined || (filePath !== undefined && relative !== filePath)) return [];
		if (workspace.route(relative)?.server.id !== entry.serverId) return [];
		return [{ path: relative, items: entry.items }];
	});
}
