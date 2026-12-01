import type { FileChangeType, SymbolInformation, WorkspaceSymbol } from "vscode-languageserver-protocol";

import type { LspSaveReceipt } from "./diagnostics.ts";
import type { LspDocumentSession } from "./document-session.ts";
import { LspClientLifecycle } from "./lifecycle.ts";
import type { DiagnosticsLedger } from "../diagnostics/ledger.ts";
import { requestWorkspaceSymbols, resolveWorkspaceSymbol } from "../protocol/features.ts";
import type { TrackLspGroup } from "../protocol/transport.ts";
import { diagnosticHints } from "../diagnostics/hints.ts";
import { createOperationDeadline, waitUnlessAborted } from "../analysis/deadline.ts";
import type { LspClientDocumentContext, LspConfig, LspErrorDiagnostic, LspDocumentSymbols, LspRequestResult, LspServerConfig, LspServerStatus } from "../types.ts";

/** 稳定客户端入口，连接代及其业务状态由 lifecycle 统一拥有。 */
export class LspClient {
	private readonly lifecycle: LspClientLifecycle;

	constructor(
		private readonly root: string,
		readonly server: LspServerConfig,
		config: LspConfig,
		private readonly ledger: DiagnosticsLedger,
		onCrash: (message: string) => void,
		trackGroup?: TrackLspGroup,
	) {
		this.lifecycle = new LspClientLifecycle(root, server, config, ledger, onCrash, trackGroup);
	}

	status(): LspServerStatus {
		const lastError = this.lifecycle.lastErrorMessage();
		return {
			id: this.server.id, root: this.root, status: this.lifecycle.status(),
			open_documents: this.lifecycle.session()?.documents.openCount() ?? 0,
			diagnostics: this.ledger.count(this.server.id),
			...(lastError === undefined ? {} : { last_error: lastError }),
		};
	}

	async prewarm(): Promise<void> {
		await this.lifecycle.ensureReady();
	}

	shutdown(): Promise<void> {
		return this.lifecycle.shutdown();
	}

	async saveAndCollectDiagnosticsBatch(documents: readonly LspClientDocumentContext[]): Promise<ReadonlyMap<string, LspSaveReceipt>> {
		return await this.lifecycle.withSession(session => session.diagnostics.collect(documents)) ?? new Map();
	}

	async diagnosticHints(
		{ uri, text }: LspClientDocumentContext,
		errors: readonly LspErrorDiagnostic[],
		deadline: number,
	): Promise<readonly (string | undefined)[]> {
		const timeoutMs = deadline - Date.now();
		if (timeoutMs <= 0) return [];
		const operation = createOperationDeadline(undefined, timeoutMs);
		try {
			return await this.lifecycle.withSession((session) => waitUnlessAborted(session.documents.enqueue(uri, async () => {
				if (operation.signal.aborted || !session.documents.hasContent(uri, text)) return [];
				const snapshot = this.ledger.snapshot(this.server.id, uri);
				return snapshot ? diagnosticHints(session.connection, uri, snapshot.diagnostics, errors, deadline, operation.signal) : [];
			}), operation.signal), operation.signal) ?? [];
		} finally {
			operation.dispose();
		}
	}

	didChangeWatchedFiles(changes: readonly { filePath: string; type: FileChangeType }[]): Promise<void> {
		return this.lifecycle.didChangeWatchedFiles(changes);
	}

	async documentSymbols(document: LspClientDocumentContext, signal: AbortSignal): Promise<LspRequestResult<LspDocumentSymbols>> {
		return await this.lifecycle.withSession((session) => session.documents.documentSymbols(document, signal), signal) ?? { status: "unavailable" };
	}

	async workspaceSymbols(query: string, signal: AbortSignal): Promise<LspRequestResult<Array<SymbolInformation | WorkspaceSymbol>>> {
		return await this.lifecycle.withSession((session) => requestWorkspaceSymbols(session.connection, query, signal), signal) ?? { status: "unavailable" };
	}

	async resolveWorkspaceSymbol(symbol: WorkspaceSymbol, signal: AbortSignal): Promise<LspRequestResult<WorkspaceSymbol>> {
		return await this.lifecycle.withSession((session) => resolveWorkspaceSymbol(session.connection, symbol, signal), signal) ?? { status: "unavailable" };
	}

	withDocument<T>(document: LspClientDocumentContext, signal: AbortSignal, operation: (session: LspDocumentSession) => Promise<T>): Promise<T | undefined> {
		return this.lifecycle.withSession((session) => session.documents.withDocument(document, signal, operation), signal);
	}
}
