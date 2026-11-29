import path from "node:path";
import { FileChangeType } from "vscode-languageserver-protocol";
import type { LspMutationInput, LspDocumentAnalysisInput } from "../file-operations.ts";

import type { AnalyzedFileIndex, CodeAnalysis } from "../../code-index/types.ts";
import { analyzeLspDocument } from "../analysis/document.ts";
import { AnalysisRequests } from "../analysis/requests.ts";
import { lspDocument } from "../client/document-session.ts";
import { codeAnalysis as runCodeAnalysis, type LspCodeAnalysisInput } from "../analysis/code-analysis.ts";
import {
	beforeDiagnostics as readBeforeDiagnostics,
	didWriteBatch as collectWriteDiagnostics,
	knownDiagnostics as listKnownDiagnostics,
} from "../diagnostics/operations.ts";
import { waitUnlessAborted } from "../analysis/deadline.ts";
import { LspManagerRuntime, type LspSite } from "./runtime.ts";
import type {
	LspMutationBaseline,
	LspDiagnosticsSummary,
	LspStatus,
} from "../types.ts";

export type { LspCodeAnalysisInput } from "../analysis/code-analysis.ts";

export interface LspCodeAnalysisPreparationInput {
	readonly root: string;
	readonly paths: readonly string[];
	readonly signal?: AbortSignal;
}

/** 进程内 LSP 管理器：负责对外协调各个专用服务。 */
export class LspManager {
	private readonly runtime: LspManagerRuntime;
	constructor(site?: LspSite) { this.runtime = new LspManagerRuntime(site); }

	status(root = process.cwd()): Promise<LspStatus> {
		return this.runtime.status(root);
	}

	reload(): Promise<void> {
		return this.runtime.reload();
	}

	documentAnalysis(input: LspDocumentAnalysisInput): Promise<AnalyzedFileIndex | undefined> {
		return this.runtime.withClientOperation(() => this.analyzeDocument(input));
	}

	codeAnalysis(input: LspCodeAnalysisInput): Promise<CodeAnalysis | undefined> {
		return this.runtime.withClientOperation(async () => {
			const workspace = await this.runtime.workspace(input.root);
			return workspace === undefined ? undefined : runCodeAnalysis(workspace, input);
		});
	}

	prepareCodeAnalysis(input: LspCodeAnalysisPreparationInput): Promise<void> {
		return this.runtime.withClientOperation(async () => {
			const workspace = await this.runtime.workspace(input.root);
			if (workspace === undefined || input.signal?.aborted === true) return;
			const servers = workspace.serversForPaths(input.paths);
			await Promise.all(servers.map(async (server) => {
				if (input.signal === undefined) {
					await workspace.client(server);
					return;
				}
				await waitUnlessAborted(workspace.client(server), input.signal);
			}));
		});
	}

	beforeMutation(input: Pick<LspMutationInput, "workspaceRoot" | "filePath">): Promise<LspMutationBaseline | undefined> {
		return readBeforeDiagnostics(this.runtime, input.workspaceRoot, input.filePath);
	}

	didChangeWatchedFiles(
		changes: readonly { root: string; filePath: string; type: FileChangeType }[],
	): Promise<void> {
		return this.runtime.withClientOperation(async () => {
			const byRoot = Map.groupBy(changes, change => path.resolve(change.root));
			await Promise.all(Array.from(byRoot, async ([root, grouped]) => {
				const workspace = await this.runtime.workspace(root);
				if (workspace === undefined) return;
				await Promise.all(workspace.startedClients().map((client) => client.didChangeWatchedFiles(grouped)));
			}));
		});
	}

	async afterMutation(input: LspMutationInput): Promise<LspDiagnosticsSummary | undefined> {
		return (await this.afterMutationBatch([input]))[0];
	}

	/** 协议失败由连接层表达，意外错误交给文件工具的增强边界。 */
	async afterMutationBatch(inputs: readonly LspMutationInput[]): Promise<readonly (LspDiagnosticsSummary | undefined)[]> {
		await this.didChangeWatchedFiles(inputs.map((input) => ({
			root: input.workspaceRoot,
			filePath: input.filePath,
			type: input.created ? FileChangeType.Created : FileChangeType.Changed,
		})));
		return collectWriteDiagnostics(this.runtime, inputs);
	}

	knownDiagnostics(root: string, filePath?: string): Promise<Array<{ path: string; items: LspDiagnosticsSummary["items"] }>> {
		return listKnownDiagnostics(this.runtime, root, filePath);
	}

	private async analyzeDocument(input: LspDocumentAnalysisInput): Promise<AnalyzedFileIndex | undefined> {
		const workspace = await this.runtime.workspace(input.workspaceRoot);
		if (workspace === undefined) return undefined;
		const route = workspace.routeForFile(input.filePath);
		if (route === undefined) return undefined;
		const requests = new AnalysisRequests(input.signal, workspace.config.request_timeout_ms);
		try {
			const result = await requests.run(async () => {
				const client = await workspace.client(route.server);
				if (client === undefined || requests.signal.aborted) return undefined;
				const symbols = await client.documentSymbols(lspDocument(input.filePath, input.content, route.languageId), requests.options);
				return symbols.status === "ok" ? analyzeLspDocument({
					path: path.relative(input.workspaceRoot, input.filePath).split(path.sep).join("/"), text: input.content,
				}, symbols.value, input.filePath) : undefined;
			});
			return result.status === "ok" ? result.value : undefined;
		} finally {
			requests.dispose();
		}
	}
}
