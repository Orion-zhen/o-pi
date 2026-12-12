import { milliseconds } from "../../../platform/time.ts";
import path from "node:path";
import { FileChangeType } from "vscode-languageserver-protocol";
import { finishBatch, type LspMutationInput, type LspDocumentAnalysisInput } from "../file-operations.ts";

import { SourceIndex } from "../../code-index/source/source-index.ts";
import type { CodeAnalysis, SymbolCodeUnit } from "../../code-index/types.ts";
import { analyzeLspDocument } from "../analysis/document.ts";
import { AnalysisRequests } from "../analysis/requests.ts";
import { lspDocument } from "../client/document-session.ts";
import { codeAnalysis as runCodeAnalysis, type LspCodeAnalysisInput } from "../analysis/code-analysis.ts";
import {
	collectWriteDiagnostics,
	knownDiagnostics as listKnownDiagnostics,
} from "../diagnostics/operations.ts";
import { pathToFileUri } from "../protocol/uri.ts";
import { waitUnlessAborted } from "../analysis/deadline.ts";
import { LspManagerRuntime, type LspSite } from "./runtime.ts";
import type {
	LspMutationBaseline,
	LspDiagnosticsSummary,
	LspStatus,
} from "../types.ts";

interface LspCodeAnalysisPreparationInput {
	readonly root: string;
	readonly paths: readonly string[];
	readonly signal?: AbortSignal;
}

/** 进程内 LSP 管理器：负责对外协调各个专用服务。 */
export class LspManager {
	private readonly runtime: LspManagerRuntime;
	constructor(site?: LspSite) { this.runtime = new LspManagerRuntime(site); }

	status(root: string): Promise<LspStatus> {
		return this.runtime.status(root);
	}

	reload(): Promise<void> {
		return this.runtime.reload();
	}

	documentAnalysis(input: LspDocumentAnalysisInput): Promise<SymbolCodeUnit[] | undefined> {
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
			const starting = Promise.all(servers.map(server => workspace.client(server).prewarm()));
			await (input.signal ? waitUnlessAborted(starting, input.signal) : starting);
		});
	}

	async beforeMutation({ workspaceRoot, filePath }: Pick<LspMutationInput, "workspaceRoot" | "filePath">): Promise<LspMutationBaseline | undefined> {
		const workspace = await this.runtime.workspace(workspaceRoot);
		if (!workspace?.config.diagnostics.enabled) return undefined;
		const serverId = workspace.routeForFile(filePath)?.server.id;
		if (serverId === undefined) return undefined;
		return {
			serverId,
			file: workspace.diagnostics.snapshot(serverId, pathToFileUri(filePath)),
			related: workspace.diagnostics.recent(serverId, 32),
		};
	}

	async afterMutation(input: LspMutationInput): Promise<LspDiagnosticsSummary | undefined> {
		return (await this.afterMutationBatch([input]))[0];
	}

	/** 同一批通知和诊断不能跨越 reload。同一文件只同步最后一次写入。 */
	afterMutationBatch(inputs: readonly LspMutationInput[]): Promise<readonly (LspDiagnosticsSummary | undefined)[]> {
		return this.runtime.withClientOperation(async () => {
			const results = new Map<LspMutationInput, LspDiagnosticsSummary | undefined>();
			const byRoot = Map.groupBy(inputs, write => path.resolve(write.workspaceRoot));
			await finishBatch(Array.from(byRoot, async ([root, writes]) => {
				const workspace = await this.runtime.workspace(root);
				if (!workspace) return;
				const latest = new Map(writes.map(write => [pathToFileUri(write.filePath), write]));
				const changes = Array.from(latest.values(), write => ({
					filePath: write.filePath, type: write.created ? FileChangeType.Created : FileChangeType.Changed,
				} as const));
				await finishBatch(workspace.startedClients().map(client => client.didChangeWatchedFiles(changes)));
				if (!workspace.config.diagnostics.enabled) return;
				const summaries = await collectWriteDiagnostics(workspace, latest);
				for (const write of writes) results.set(write, summaries.get(pathToFileUri(write.filePath)));
			}));
			return inputs.map(input => results.get(input));
		});
	}

	async knownDiagnostics(root: string, filePath?: string) {
		const workspace = await this.runtime.workspace(root);
		return workspace ? listKnownDiagnostics(workspace, filePath) : [];
	}

	private async analyzeDocument(input: LspDocumentAnalysisInput): Promise<SymbolCodeUnit[] | undefined> {
		const workspace = await this.runtime.workspace(input.workspaceRoot);
		if (workspace === undefined) return undefined;
		const route = workspace.routeForFile(input.filePath);
		if (route === undefined) return undefined;
		const requests = new AnalysisRequests(input.signal, milliseconds(workspace.config.request_timeout_seconds));
		try {
			const result = await requests.run(async (signal) => {
				const client = workspace.client(route.server);
				const symbols = await client.documentSymbols(lspDocument(input.filePath, input.content, route.languageId), signal);
				return symbols.status === "ok" ? analyzeLspDocument({
					path: path.relative(input.workspaceRoot, input.filePath).split(path.sep).join("/"), filePath: input.filePath,
				}, new SourceIndex(input.content), symbols.value) : undefined;
			});
			return result.status === "ok" ? result.value : undefined;
		} finally {
			requests.dispose();
		}
	}
}
