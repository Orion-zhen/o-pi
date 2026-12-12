import { milliseconds } from "../../../platform/time.ts";
import pLimit from "p-limit";

import type {
	AnalyzedCodeFile,
	CodeAnalysis,
	CodeAnalysisCoverage,
	CodeAnalysisStatus,
	CodeAnalysisInput,
	CodeAnalysisTarget,
	CodeDocument,
	CodeFeatureResult,
	CodeFileAnalysis,
	IndexedCodeUnit,
} from "../../code-index/types.ts";
import type { CodeRelation } from "../../code-index/relations/types.ts";
import { queryAnchor } from "../../code-index/units/declarations.ts";
import { enclosingCodeUnits } from "../../code-index/units/enclosing.ts";
import { LspClient } from "../client/client.ts";
import { lspDocument } from "../client/document-session.ts";
import { analyzeLspDocument } from "./document.ts";
import { resolveWorkspaceSymbolSeeds, type RoutedTarget, type WorkspaceSymbolFile } from "./workspace-symbols.ts";
import type { LspWorkspace } from "../manager/workspace.ts";
import { symbolRelations } from "./symbol-relations.ts";
import { definitionRelations } from "./definition-relations.ts";
import { RelationLocations } from "./relation-locations.ts";
import { SourceIndex } from "../../code-index/source/source-index.ts";
import { mergeCodeStructure } from "../../code-index/units/structure.ts";
import { applyRelationEvidence, normalizeRelationEvidence } from "../../code-index/relations/authority.ts";
import { AnalysisRequests } from "./requests.ts";
import { normalizeSymbolText, type WorkspaceSymbolSeed } from "./symbols.ts";

const CODE_ANALYSIS_CONCURRENCY = 2;
const CODE_ANALYSIS_SYMBOL_LIMIT = 3;

interface DocumentSelection {
	readonly file: AnalyzedCodeFile;
	readonly symbols: CodeAnalysisStatus;
	readonly relations: readonly CodeRelation[];
}

interface PendingFileAnalysis extends CodeFileAnalysis {
	readonly relations: readonly CodeRelation[];
}

export interface LspCodeAnalysisInput extends CodeAnalysisInput {
	readonly root: string;
	load(path: string): Promise<(CodeDocument & { readonly filePath: string }) | undefined>;
}

/** 每个目标独立保留结果，关系在全部文件完成后统一归一化。 */
export async function codeAnalysis(workspace: LspWorkspace, input: LspCodeAnalysisInput): Promise<CodeAnalysis | undefined> {
	if (input.signal?.aborted) return undefined;
	const requests = new AnalysisRequests(input.signal, milliseconds(workspace.config.request_timeout_seconds));
	try {
		const routes: RoutedTarget[] = [];
		const unsupported: CodeFileAnalysis[] = [];
		const enabled = !input.allowRelated || workspace.config.grep.workspace_symbols && workspace.config.grep.max_symbols > 0;
		for (const target of input.targets) {
			const route = workspace.route(target.path);
			if (route && enabled) routes.push({ target, route });
			else unsupported.push({ coverage: { path: target.path, symbols: "unsupported" } });
		}
		if (routes.length === 0) return { results: unsupported };
		const analyzed = input.allowRelated
			? await analyzeRelatedDocuments(workspace, input, routes, requests)
			: await pLimit(CODE_ANALYSIS_CONCURRENCY).map(routes, async ({ target, route }) => {
				const selection = await analyzeDocumentSelection(input, target.path, route.languageId, workspace.client(route.server), requests, units => unitsForRanges(units, target.ranges));
				return selectionResult({ path: target.path, symbols: "unsupported" }, selection);
			});
		if (requests.signal.aborted) return undefined;
		const relations = normalizeRelationEvidence(analyzed.flatMap((result) => result.relations));
		return {
			results: analyzed.map(({ coverage, file }): CodeFileAnalysis => {
				if (file === undefined) return { coverage };
				applyRelationEvidence(file.analysis, relations);
				return { coverage, file };
			}).concat(unsupported),
		};
	} finally {
		requests.dispose();
	}
}

async function analyzeRelatedDocuments(
	workspace: LspWorkspace,
	input: LspCodeAnalysisInput,
	routes: readonly RoutedTarget[],
	requests: AnalysisRequests,
): Promise<PendingFileAnalysis[]> {
	const { hits, files } = await resolveWorkspaceSymbolSeeds(workspace, input.query, routes, requests);
	const exact = hits.filter(({ seed }) => seed.exact);
	const prioritized = exact.length > 0 ? exact : hits;
	const limit = Math.min(CODE_ANALYSIS_SYMBOL_LIMIT, input.limit);
	const selected = Map.groupBy(prioritized.slice(0, limit), hit => hit.file);
	const skipped = new Set(prioritized.slice(limit).map(hit => hit.file));
	const coverage = (file: WorkspaceSymbolFile): CodeAnalysisCoverage => ({
		path: file.path, workspaceSymbols: file.status, symbols: skipped.has(file) ? "skipped" : file.status,
	});
	const analyzed = await pLimit(CODE_ANALYSIS_CONCURRENCY).map(selected, async ([file, grouped]) => {
		const selection = await analyzeDocumentSelection(input, file.path, file.languageId, file.client, requests, (units) => {
			const selected = new Map<string, IndexedCodeUnit>();
			for (const { seed } of grouped) {
				const unit = unitForSeed(units, seed);
				if (unit === undefined) return undefined;
				selected.set(unit.id, unit);
			}
			return [...selected.values()];
		});
		return selectionResult(coverage(file), selection);
	});
	for (const file of files) {
		if (!selected.has(file)) analyzed.push(fileResult(coverage(file)));
	}
	return analyzed;
}

/** 仅保留分析事实，候选回退由搜索接纳边界决定。 */
function fileResult(coverage: CodeAnalysisCoverage): PendingFileAnalysis {
	return { coverage, relations: [] };
}

function selectionResult(coverage: CodeAnalysisCoverage, selection: CodeFeatureResult<DocumentSelection>): PendingFileAnalysis {
	if (selection.status !== "ok") return fileResult({ ...coverage, symbols: selection.status });
	const { file, relations, symbols } = selection.value;
	return {
		coverage: { ...coverage, symbols: coverage.symbols === "skipped" ? "skipped" : symbols },
		file, relations,
	};
}

async function analyzeDocumentSelection(
	input: LspCodeAnalysisInput,
	relativePath: string,
	languageId: string,
	client: LspClient,
	requests: AnalysisRequests,
	select: (units: readonly IndexedCodeUnit[]) => readonly IndexedCodeUnit[] | undefined,
): Promise<CodeFeatureResult<DocumentSelection>> {
	const loaded = await requests.run(async (signal) => {
		const document = await input.load(relativePath);
		if (document === undefined || signal.aborted) return undefined;
		const syntax = await input.syntax(document, signal);
		return { document, syntax };
	});
	if (loaded.status !== "ok") return loaded;
	const { document, syntax } = loaded.value;
	const result = await client.withDocument(lspDocument(document.filePath, document.text, languageId), requests.signal, async (session) => {
		const response = await session.symbols();
		const index = new SourceIndex(document.text);
		const parsed = response.status === "ok" ? analyzeLspDocument(document, index, response.value) : undefined;
		const symbols = response.status === "ok" && parsed === undefined ? "unavailable" : response.status;
		const analysis = mergeCodeStructure(syntax, parsed);
		if (analysis.status !== "parsed") return undefined;
		const selected = select(analysis.units);
		if (selected === undefined) return undefined;
		const locations = new RelationLocations(input, requests, { document, analysis, index });
		const limit = pLimit(CODE_ANALYSIS_CONCURRENCY);
		const enhanced = await limit.map(selected, async (unit) => {
			const position = index.positionForByte(queryAnchor(unit).startByte);
			return { id: unit.id, result: await symbolRelations(session, position, unit, locations) };
		});
		const relations = enhanced.flatMap((item) => item.result.relations);
		const definitions = await definitionRelations(session, analysis, selected, relations, locations);
		relations.push(...definitions.relations);
		const statuses = new Map(enhanced.map((item) => [item.id, item.result.status]));
		const selectedIds = new Set(selected.map((unit) => unit.id));
		const byId = new Map(analysis.units.map((unit) => [unit.id, unit]));
		const inSelection = (unit: IndexedCodeUnit): boolean => {
			for (let current: IndexedCodeUnit | undefined = unit; current !== undefined; current = current.parentId === undefined ? undefined : byId.get(current.parentId)) {
				if (selectedIds.has(current.id)) return true;
			}
			return false;
		};
		return { symbols, relations, file: { selectedIds: [...selectedIds], analysis: {
			...analysis,
			units: analysis.units.filter((unit) => !input.allowRelated || inSelection(unit))
				.map((unit) => ({ ...unit, authority: "defined" as const, relationStatus: {
					...(statuses.get(unit.id) ?? { incomingCalls: "skipped", outgoingCalls: "skipped", references: "skipped" }),
					definitions: definitions.statuses.get(unit.id) ?? "skipped",
					validation: locations.status,
				} })),
		} } };
	});
	return result === undefined ? { status: "unavailable" } : { status: "ok", value: result };
}

function unitForSeed(units: readonly IndexedCodeUnit[], seed: WorkspaceSymbolSeed): IndexedCodeUnit | undefined {
	const name = normalizeSymbolText(seed.symbol);
	const qualified = seed.qualified_symbol === undefined ? undefined : normalizeSymbolText(seed.qualified_symbol);
	const line = seed.range.start.line + 1;
	return units.filter((unit) => {
		const unitName = normalizeSymbolText(unit.name ?? "");
		const unitQualified = unit.qualifiedName === undefined ? undefined : normalizeSymbolText(unit.qualifiedName);
		return unitName === name || (qualified !== undefined && unitQualified === qualified);
	}).sort((left, right) =>
		Number(!(left.startLine <= line && line <= left.endLine)) - Number(!(right.startLine <= line && line <= right.endLine))
		|| Math.abs(left.startLine - line) - Math.abs(right.startLine - line)
		|| (left.endByte - left.startByte) - (right.endByte - right.startByte)
		|| compareString(left.id, right.id))[0];
}

function unitsForRanges(units: readonly IndexedCodeUnit[], ranges: CodeAnalysisTarget["ranges"]): IndexedCodeUnit[] {
	const selected = new Map<string, IndexedCodeUnit>();
	for (const unit of enclosingCodeUnits(units, ranges)) {
		if (unit !== undefined) selected.set(unit.id, unit);
	}
	return [...selected.values()];
}

function compareString(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}
