import { milliseconds } from "../../../platform/time.ts";
import type { Diagnostic, DiagnosticRelatedInformation } from "vscode-languageserver-protocol";
import { DiagnosticSeverity } from "vscode-languageserver-protocol";

import type { LspConfig, LspDiagnosticItem, LspDiagnosticSnapshot, LspDiagnosticsSummary, LspSeverityName, MutationLineRange } from "../types.ts";
import { fileUriToPath, workspaceRelativePath } from "../protocol/uri.ts";

const severityOrder: Record<LspSeverityName, number> = {
	error: 1,
	warning: 2,
	information: 3,
	hint: 4,
};

type DiagnosticsListener = (snapshot: LspDiagnosticSnapshot) => void;

interface DiagnosticEntry { current: LspDiagnosticSnapshot }

/** 工作区内按服务器和 URI 查找诊断，列表保留首次发布顺序。 */
export class DiagnosticsLedger {
	private readonly byServer = new Map<string, Map<string, DiagnosticEntry>>();
	private readonly ordered: DiagnosticEntry[] = [];
	private readonly listeners = new Map<string, Set<DiagnosticsListener>>();
	private nextRevision = 0;

	constructor(private readonly root: string, private readonly config: LspConfig["diagnostics"]) {}

	update(serverId: string, uri: string, diagnostics: readonly Diagnostic[]): LspDiagnosticSnapshot {
		this.nextRevision += 1;
		const snapshot: LspDiagnosticSnapshot = {
			serverId,
			uri,
			items: diagnostics
				.map((diagnostic) => toItem(this.root, diagnostic, this.config.max_related_locations))
				.filter((item) => severityOrder[item.severity] <= severityOrder[this.config.min_severity]),
			diagnostics,
			revision: this.nextRevision,
			updatedAt: Date.now(),
		};
		let entries = this.byServer.get(serverId);
		if (!entries) {
			entries = new Map();
			this.byServer.set(serverId, entries);
		}
		const existing = entries.get(uri);
		if (existing) existing.current = snapshot;
		else {
			const entry = { current: snapshot };
			entries.set(uri, entry);
			this.ordered.push(entry);
		}
		for (const listener of this.listeners.get(uri) ?? []) listener(snapshot);
		return snapshot;
	}

	snapshot(serverId: string, uri: string): LspDiagnosticSnapshot | undefined {
		return this.byServer.get(serverId)?.get(uri)?.current;
	}

	revision(serverId: string, uri: string): number {
		return this.snapshot(serverId, uri)?.revision ?? 0;
	}

	all(): LspDiagnosticSnapshot[] {
		return this.ordered.map(entry => entry.current);
	}

	recent(serverId: string, limit: number): LspDiagnosticSnapshot[] {
		return Array.from(this.byServer.get(serverId)?.values() ?? [], entry => entry.current)
			.sort((left, right) => right.revision - left.revision)
			.slice(0, limit);
	}

	count(serverId: string): number {
		let count = 0;
		for (const { current: entry } of this.byServer.get(serverId)?.values() ?? []) {
			const filePath = fileUriToPath(entry.uri);
			if (filePath !== undefined && workspaceRelativePath(this.root, filePath) !== undefined) count += entry.items.length;
		}
		return count;
	}

	waitForNewer(
		serverId: string,
		uri: string,
		afterRevision: number,
		deadline: number,
	): Promise<LspDiagnosticSnapshot | undefined> {
		const current = this.snapshot(serverId, uri);
		const maxWaitMs = deadline - Date.now();
		if (maxWaitMs <= 0) return Promise.resolve(current && current.revision > afterRevision ? current : undefined);

		return new Promise((resolve) => {
			let settleTimer: NodeJS.Timeout | undefined;

			const finish = (snapshot: LspDiagnosticSnapshot | undefined): void => {
				clearTimeout(settleTimer);
				clearTimeout(deadlineTimer);
				listeners.delete(scheduleSettle);
				if (listeners.size === 0) this.listeners.delete(uri);
				resolve(snapshot);
			};
			const scheduleSettle = (snapshot: LspDiagnosticSnapshot): void => {
				if (snapshot.serverId !== serverId || snapshot.revision <= afterRevision) return;
				clearTimeout(settleTimer);
				const elapsed = Math.max(0, Date.now() - snapshot.updatedAt);
				const remaining = Math.max(0, milliseconds(this.config.settle_seconds) - elapsed);
				if (remaining === 0) {
					finish(snapshot);
					return;
				}
				settleTimer = setTimeout(() => finish(snapshot), remaining);
			};

			const listeners = this.listeners.get(uri) ?? new Set<DiagnosticsListener>();
			this.listeners.set(uri, listeners);
			listeners.add(scheduleSettle);
			const deadlineTimer = setTimeout(() => finish(undefined), maxWaitMs);
			if (current) scheduleSettle(current);
		});
	}
}

export function summarizeDiagnostics(
	after: LspDiagnosticSnapshot,
	baseline: LspDiagnosticSnapshot | undefined,
	changedRanges?: readonly MutationLineRange[],
): LspDiagnosticsSummary {
	const baselineKnown = baseline !== undefined;
	const fileErrors = after.items.filter((item) => item.severity === "error").length;
	const fileWarnings = after.items.filter((item) => item.severity === "warning").length;
	const added = new Set(newDiagnosticItems(after.items, baseline?.items ?? []));
	const selected = after.items
		.filter((item) => changedRanges === undefined || item.severity === "error"
			|| baselineKnown && added.has(item) && item.severity === "warning"
				&& changedRanges.some((range) => item.line >= range.startLine && item.line <= range.endLine))
		.sort((left, right) => severityOrder[left.severity] - severityOrder[right.severity]
			|| Number(!added.has(left)) - Number(!added.has(right)));
	return {
		status: fileErrors > 0 ? "errors" : fileWarnings > 0 ? "warnings" : "clean",
		file_errors: fileErrors,
		file_warnings: fileWarnings,
		baseline: baselineKnown ? "known" : "unknown",
		items: selected.map((item) => ({
			...item,
			...(baselineKnown ? { change: added.has(item) ? "new" as const : "existing" as const } : {}),
		})),
	};
}

export function newDiagnosticItems(afterItems: readonly LspDiagnosticItem[], beforeItems: readonly LspDiagnosticItem[]): LspDiagnosticItem[] {
	const remaining = countKeys(beforeItems);
	const newItems: LspDiagnosticItem[] = [];
	for (const item of afterItems) {
		const key = diffKey(item);
		const count = remaining.get(key) ?? 0;
		if (count > 0) remaining.set(key, count - 1);
		else newItems.push(item);
	}
	return newItems;
}

export function emptySummary(status: "unavailable" | "timeout", baseline: "known" | "unknown" = "unknown"): LspDiagnosticsSummary {
	return {
		status,
		file_errors: 0,
		file_warnings: 0,
		baseline,
		items: [],
	};
}

function severityName(value: DiagnosticSeverity | undefined): LspSeverityName {
	if (value === DiagnosticSeverity.Error) return "error";
	if (value === DiagnosticSeverity.Warning) return "warning";
	if (value === DiagnosticSeverity.Information) return "information";
	return "hint";
}

function toItem(root: string, diagnostic: Diagnostic, maxRelatedLocations: number): LspDiagnosticItem {
	const message = normalizeMessage(diagnosticMessage(diagnostic.message));
	const related = diagnostic.relatedInformation
		?.slice(0, maxRelatedLocations)
		.map((information) => formatRelatedInformation(root, information));
	const item: LspDiagnosticItem = {
		severity: severityName(diagnostic.severity),
		line: diagnostic.range.start.line + 1,
		column: diagnostic.range.start.character + 1,
		message: related === undefined || related.length === 0 ? message : `${message} [related: ${related.join("; ")}]`,
	};
	if (diagnostic.code !== undefined) item.code = String(diagnostic.code);
	if (diagnostic.source !== undefined) item.source = diagnostic.source;
	return item;
}

function formatRelatedInformation(root: string, information: DiagnosticRelatedInformation): string {
	const filePath = fileUriToPath(information.location.uri);
	const location = filePath === undefined
		? information.location.uri
		: workspaceRelativePath(root, filePath) ?? filePath;
	const line = information.location.range.start.line + 1;
	const column = information.location.range.start.character + 1;
	return `${location}:${line}:${column} ${normalizeMessage(information.message)}`;
}

function countKeys(items: readonly LspDiagnosticItem[]): Map<string, number> {
	const result = new Map<string, number>();
	for (const item of items) result.set(diffKey(item), (result.get(diffKey(item)) ?? 0) + 1);
	return result;
}

function diffKey(item: LspDiagnosticItem): string {
	return [item.severity, item.source ?? "", item.code ?? "", normalizeMessage(item.message)].join("|");
}

function normalizeMessage(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function diagnosticMessage(value: Diagnostic["message"]): string {
	return typeof value === "string" ? value : value.value;
}
