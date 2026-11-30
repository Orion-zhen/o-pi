import type { LspClient } from "../client/client.ts";
import type { LspSaveReceipt } from "../client/diagnostics.ts";
import { finishBatch, type LspMutationInput } from "../file-operations.ts";
import type { LspWorkspace } from "../manager/workspace.ts";
import { fileUriToPath, workspaceRelativePath } from "../protocol/uri.ts";
import type { LspClientDocumentContext, LspDiagnosticsSummary, LspErrorDiagnostic } from "../types.ts";
import { emptySummary, summarizeDiagnostics } from "./ledger.ts";
import { relatedDiagnostics } from "./related.ts";

interface RoutedWrite {
	write: LspMutationInput;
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
		routed.push({ write, client: workspace.client(route.server), document: {
			uri, text: write.content, languageId: route.languageId,
		} });
	}

	const config = workspace.config.diagnostics;
	await finishBatch(Array.from(Map.groupBy(routed, item => item.client), async ([client, group]) => {
		const documents = group.map(item => item.document);
		const saved = await client.saveAndCollectDiagnosticsBatch(documents);
		const summaries = await finishBatch(group.map(async ({ write, document: { uri } }) => {
			const receipt = saved.get(uri);
			const summary = await summarizeWrite(workspace, client.diagnosticSource(), uri, write, receipt);
			results.set(uri, summary);
			return { write, summary, result: receipt?.result };
		}));
		const excluded = new Set(documents.map(document => document.uri));
		for (const { write, summary, result } of summaries) {
			if (result?.kind !== "pull" || !result.related || summary.status === "timeout") continue;
			const current = result.related.filter(report => workspace.diagnostics.revision(report.source, report.uri) === report.revision);
			const related = relatedDiagnostics(workspace, current, write.baseline?.related ?? [], excluded);
			if (related.length) summary.related = related;
		}
		const deadline = Date.now() + Math.min(300, config.max_wait_ms);
		for (const { write, summary } of summaries) {
			const timeoutMs = deadline - Date.now();
			if (timeoutMs <= 0) break;
			const errors = summary.items.filter((item): item is LspErrorDiagnostic => item.severity === "error" && item.change !== "existing");
			if (!errors.length) continue;
			// 提示失败不丢弃已取得的诊断。
			const hints = await client.diagnosticHints(write.filePath, write.content, errors, timeoutMs).catch(() => []);
			for (const [index, item] of errors.entries()) {
				const hint = hints[index];
				if (hint !== undefined) item.hint = hint;
			}
		}
	}));
	return results;
}

async function summarizeWrite(workspace: LspWorkspace, source: string, uri: string, write: LspMutationInput, receipt: LspSaveReceipt | undefined) {
	const before = write.baseline?.file;
	const baseline = before?.source === source && before.uri === uri ? before : undefined;
	if (!receipt || receipt.result.kind === "unavailable") return emptySummary("unavailable", baseline ? "known" : "unknown");
	const { result, capturedRevision } = receipt;
	let snapshot;
	if (result.kind === "publish") {
		const { max_wait_ms, settle_ms } = workspace.config.diagnostics;
		snapshot = await workspace.diagnostics.waitForNewer(source, uri, capturedRevision, Math.min(max_wait_ms, result.waitMs), settle_ms);
	} else {
		const current = workspace.diagnostics.snapshot(source, uri);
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
		if (workspace.sourceForFile(absolute) !== entry.source) return [];
		return [{ path: relative, items: entry.items }];
	});
}
