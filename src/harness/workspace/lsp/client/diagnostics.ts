import { milliseconds } from "../../../platform/time.ts";
import pLimit from "p-limit";
import {
	DocumentDiagnosticRequest,
	type Diagnostic,
	type DocumentDiagnosticReport,
	type FullDocumentDiagnosticReport,
	type UnchangedDocumentDiagnosticReport,
} from "vscode-languageserver-protocol";

import { finishBatch } from "../file-operations.ts";
import type { DiagnosticsLedger } from "../diagnostics/ledger.ts";
import { LspClientDocuments } from "./documents.ts";
import type {
	LspClientDocumentContext,
	LspConfig,
	LspDiagnosticSnapshot,
} from "../types.ts";

const DIAGNOSTIC_REQUEST_CONCURRENCY = 4;

type LspSaveDiagnosticsResult =
	| { kind: "unavailable" }
	| { kind: "publish" }
	| { kind: "pull"; snapshot?: LspDiagnosticSnapshot; related?: readonly LspDiagnosticSnapshot[] };

export interface LspSaveReceipt {
	readonly capturedRevision: number;
	readonly deadline: number;
	readonly result: LspSaveDiagnosticsResult;
}

/** 保存、发布和 pull diagnostics 的 client 内部状态。 */
export class LspClientDiagnostics {
	private readonly resultIds = new Map<string, string>();

	constructor(
		private readonly serverId: string,
		private readonly config: LspConfig,
		private readonly diagnostics: DiagnosticsLedger,
		private readonly documents: LspClientDocuments,
	) {}

	publish(
		params: { uri: string; diagnostics: Diagnostic[]; version?: number },
		currentVersion: number | undefined,
	): void {
		if (params.version !== undefined && currentVersion !== undefined && params.version < currentVersion) return;
		this.diagnostics.update(this.serverId, params.uri, params.diagnostics);
	}

	async collect(documents: readonly LspClientDocumentContext[]): Promise<ReadonlyMap<string, LspSaveReceipt>> {
		const connection = this.documents.connection;
		let remainingSyncs = documents.length;
		const synchronized = Promise.withResolvers<number>();
		const diagnosticLimit = pLimit(DIAGNOSTIC_REQUEST_CONCURRENCY);
		const provider = connection.capabilities().diagnosticProvider;
		const pullProvider = typeof provider === "object" && provider !== null ? provider : undefined;

		const pending = documents.map(document => this.documents.enqueue(document.uri, async () => {
			const capturedRevision = this.diagnostics.revision(this.serverId, document.uri);
			let saved: boolean;
			try {
				saved = await this.documents.synchronizeAndSave(document);
			} finally {
				if (--remainingSyncs === 0) synchronized.resolve(Date.now() + milliseconds(this.config.diagnostics.max_wait_seconds));
			}
			const deadline = await synchronized.promise;
			let result: LspSaveDiagnosticsResult;
			if (!saved) result = { kind: "unavailable" };
			else if (!pullProvider) result = { kind: "publish" };
			else result = await diagnosticLimit(() => this.pull(document.uri, pullProvider.identifier, deadline));
			return [document.uri, { capturedRevision, deadline, result }] as const;
		}));
		try {
			return new Map(await finishBatch(pending));
		} finally {
			for (const document of documents) await this.documents.trim(document.uri);
		}
	}

	private async pull(uri: string, identifier: string | undefined, deadline: number): Promise<LspSaveDiagnosticsResult> {
		const timeoutMs = deadline - Date.now();
		if (timeoutMs <= 0) return { kind: "pull" };
		const previousResultId = this.resultIds.get(uri);
		const report = await this.documents.connection.request(DocumentDiagnosticRequest.type, {
			textDocument: { uri },
			...(identifier === undefined ? {} : { identifier }),
			...(previousResultId === undefined ? {} : { previousResultId }),
		}, { timeoutMs });
		return report.status === "ok" ? this.applyDocumentDiagnosticReport(uri, report.value) : { kind: "pull" };
	}

	private applyDocumentDiagnosticReport(uri: string, report: DocumentDiagnosticReport): LspSaveDiagnosticsResult {
		const related: LspDiagnosticSnapshot[] = [];
		for (const [relatedUri, relatedReport] of Object.entries(report.relatedDocuments ?? {})) {
			const snapshot = this.applyDiagnosticReport(relatedUri, relatedReport);
			if (snapshot !== undefined && relatedReport.kind === "full") related.push(snapshot);
		}
		const snapshot = this.applyDiagnosticReport(uri, report);
		return { kind: "pull", ...(snapshot === undefined ? {} : { snapshot }), ...(related.length === 0 ? {} : { related }) };
	}

	private applyDiagnosticReport(
		uri: string,
		report: FullDocumentDiagnosticReport | UnchangedDocumentDiagnosticReport,
	): LspDiagnosticSnapshot | undefined {
		if (report.kind === "unchanged") {
			const snapshot = this.diagnostics.snapshot(this.serverId, uri);
			if (!snapshot) return undefined;
			this.resultIds.set(uri, report.resultId);
			return snapshot;
		}
		if (report.resultId === undefined) this.resultIds.delete(uri);
		else this.resultIds.set(uri, report.resultId);
		return this.diagnostics.update(this.serverId, uri, report.items);
	}
}
