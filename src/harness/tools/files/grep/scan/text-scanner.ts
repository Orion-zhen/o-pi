import { availableParallelism } from "node:os";

import { createTextTokenMatcher } from "../../../../workspace/code-index/source/text.ts";
import type { CodeDocument } from "../../../../workspace/code-index/types.ts";
import { languageFromPath } from "../../../../platform/syntax-tree/grammars.ts";
import type { ScannedLine } from "../../../../workspace/filesystem/contracts/content.ts";
import { scannedTextLines } from "../../../../workspace/filesystem/services/text.ts";
import type { FsOperationContext, FsResult } from "../../../../workspace/filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../../../workspace/filesystem/contracts/workspace.ts";
import { fail, mapFsError, type ToolOutcome } from "../../shared/result.ts";
import type { LexicalTextAnchor, TextHit } from "../candidates.ts";
import type { GrepDocuments, ScanSource } from "../analysis/documents.ts";
import type { ScopeInventory, ScopedFile } from "./inventory.ts";
import type { QueryPlan } from "../query-plan.ts";
import { recordSkippedFile, type GrepSkipCounts } from "./skipped.ts";
import type { GrepScopeError } from "../types.ts";
import { GrepLineMatcher, type LineMatch } from "./regex-matcher.ts";
import { WorkerTaskAbortedError } from "../../../../platform/workers/worker-task-pool.ts";

const MAX_ANCHORS_PER_FILE = 64;
const FILE_SCAN_CONCURRENCY = Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2)));
const MAX_STORED_TEXT_HITS = 10_000;
const MAX_STORED_LEXICAL_ANCHORS = 10_000;

export interface TextScanStats {
	readonly searchedFiles: number;
	readonly searchedBytes: number;
	readonly droppedTextHits: number;
	readonly droppedRelatedAnchors: number;
	readonly skipped: GrepSkipCounts;
}

export interface ScannedCodeFile {
	readonly path: string;
	readonly size: number;
	readonly document: CodeDocument | undefined;
}

export interface TextScanResult {
	readonly analysisFiles: readonly ScannedCodeFile[];
	readonly hits: readonly TextHit[];
	readonly totalHits: number;
	readonly anchors: readonly LexicalTextAnchor[];
	readonly stats: TextScanStats;
	readonly scopeErrors: readonly GrepScopeError[];
}

export interface TextScannerContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly documents: GrepDocuments;
}

interface PreparedTextQuery {
	readonly queryMode: QueryPlan["queryMode"];
	readonly matcher: GrepLineMatcher;
	readonly matchTerms: (line: string) => readonly string[];
	readonly prefilter: readonly string[] | undefined;
	readonly phrase: string;
}

interface FileScanSuccess {
	readonly document: CodeDocument | undefined;
	readonly hits: TextHit[];
	readonly totalHits: number;
	readonly matchedTermCount: number;
	readonly anchors: LexicalTextAnchor[];
	readonly totalAnchors: number;
}

/** 通过 filesystem line scan 产生 regex/literal 事实命中，并同步收集零命中回退所需的有界词法证据。 */
export async function scanInventoryText(
	inventory: ScopeInventory,
	plan: QueryPlan,
	context: TextScannerContext,
): Promise<ToolOutcome<TextScanResult>> {
	const matcher = new GrepLineMatcher(plan.regex, plan.queryMode === "literal");
	try {
		return await scanText(inventory, {
			queryMode: plan.queryMode,
			matcher,
			matchTerms: createTextTokenMatcher(plan.queryTerms),
			// 限制每行的子串扫描次数。受语言环境影响的非 ASCII 词仍逐个标识符匹配。
			prefilter: plan.queryTerms.length <= 8 && plan.queryTerms.every(term => /^[\w$]+$/.test(term)) ? plan.queryTerms : undefined,
			phrase: plan.targetQuery.toLocaleLowerCase(),
		}, context);
	} catch (error) {
		if (context.operation.signal.aborted || error instanceof WorkerTaskAbortedError) return aborted(inventory.scopes[0].input);
		throw error;
	} finally {
		matcher.dispose();
	}
}

async function scanText(inventory: ScopeInventory, query: PreparedTextQuery, context: TextScannerContext): Promise<ToolOutcome<TextScanResult>> {
	const hits: TextHit[] = [];
	const anchors: LexicalTextAnchor[] = [];
	const codeEvidence = new Map<string, { document: CodeDocument | undefined; hits: number; priority: number }>();
	const scopeErrors: GrepScopeError[] = [];
	const skipped = { ...inventory.skipped };
	let searchedFiles = 0;
	let searchedBytes = 0;
	let totalHits = 0;
	let droppedTextHits = 0;
	let droppedRelatedAnchors = 0;

	for (let start = 0; start < inventory.files.length; start += FILE_SCAN_CONCURRENCY) {
		if (context.operation.signal.aborted) return aborted(inventory.files[start]?.path ?? inventory.scopes[0].input);
		const batch = inventory.files.slice(start, start + FILE_SCAN_CONCURRENCY);
		const cancellation = new AbortController();
		const signal = AbortSignal.any([context.operation.signal, cancellation.signal]);
		const scans = batch.map(async (file) => ({
			file,
			scanned: await scanFile(file, query, { ...context, operation: { ...context.operation, signal } }),
		}));
		let scannedBatch: Awaited<(typeof scans)[number]>[];
		try {
			scannedBatch = await Promise.all(scans);
		} catch (error) {
			cancellation.abort();
			await Promise.allSettled(scans);
			throw error;
		} finally {
			cancellation.abort();
		}
		for (const { file, scanned } of scannedBatch) {
			if (!scanned.ok) {
				if (scanned.error.code === "aborted") return aborted(file.path);
				if (file.explicitInputs.length > 0) {
					const { error } = mapFsError(scanned.error, { notFound: "file", path: file.path });
					for (const path of file.explicitInputs) scopeErrors.push({ path, error });
				} else if (!recordSkippedFile(skipped, scanned.error)) return mapFsError(scanned.error, { path: file.path });
				continue;
			}
			searchedFiles += 1;
			searchedBytes += file.snapshot.sizeBytes;
			totalHits += scanned.value.totalHits;
			const retainedHits = scanned.value.hits.slice(0, MAX_STORED_TEXT_HITS - hits.length);
			hits.push(...retainedHits);
			droppedTextHits += scanned.value.totalHits - retainedHits.length;
			const retainedAnchors = scanned.value.anchors.slice(0, MAX_STORED_LEXICAL_ANCHORS - anchors.length);
			anchors.push(...retainedAnchors);
			if (languageFromPath(file.path) !== "text") {
				const exact = (codeEvidence.get(file.path)?.hits ?? 0) + retainedHits.length;
				const phrases = retainedAnchors.filter(anchor => anchor.phrase).length;
				const priority = exact * 1_000_000 + phrases * 100_000 + scanned.value.matchedTermCount * 10_000;
				codeEvidence.set(file.path, { document: scanned.value.document, hits: exact, priority });
			}
			droppedRelatedAnchors += scanned.value.totalAnchors - retainedAnchors.length;
		}
	}
	if (totalHits > 0) context.documents.retain(new Set(hits.map((hit) => hit.path)));

	const analysisFiles = inventory.files.flatMap(({ path, snapshot }) => {
		const evidence = codeEvidence.get(path);
		if (!evidence || (totalHits > 0 && evidence.hits === 0)) return [];
		return [{ path, size: snapshot.sizeBytes, document: evidence.document, priority: evidence.priority }];
	}).sort((a, b) => b.priority - a.priority || a.size - b.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return {
		analysisFiles,
		hits,
		totalHits,
		anchors,
		stats: {
			searchedFiles,
			searchedBytes,
			droppedTextHits,
			droppedRelatedAnchors,
			skipped,
		},
		scopeErrors,
	};
}

async function scanFile(
	file: ScopedFile,
	query: PreparedTextQuery,
	context: TextScannerContext,
): Promise<FsResult<FileScanSuccess>> {
	let source: ScanSource | undefined;
	if (context.documents.eligible(file.path)) {
		const loaded = await context.documents.source(file);
		if (!loaded.ok) return loaded;
		source = loaded.value;
	}
	const fileHits: TextHit[] = [];
	const anchors: LexicalTextAnchor[] = [];
	const matchedTerms = new Set<string>();
	let totalHits = 0;
	let totalAnchors = 0;
	const consumeLine = (line: ScannedLine, match: LineMatch | undefined): void => {
		if (match !== undefined) {
			totalHits += 1;
			if (fileHits.length < MAX_STORED_TEXT_HITS) {
				fileHits.push(createTextHit(file.path, line, match, query.queryMode));
			}
		}
		if (!query.phrase) return;
		const normalized = line.text.toLocaleLowerCase();
		const hasPhrase = normalized.includes(query.phrase);
		if (!hasPhrase && query.prefilter && !query.prefilter.some(term => normalized.includes(term))) return;
		const lineTerms = query.matchTerms(line.text);
		for (const term of lineTerms) matchedTerms.add(term);
		if (lineTerms.length > 0 || hasPhrase) {
			totalAnchors += 1;
			if (anchors.length < MAX_ANCHORS_PER_FILE) {
				anchors.push(createLexicalAnchor(file.path, line, lineTerms, hasPhrase));
			}
		}
	};
	let pending: ScannedLine[] = [];
	let pendingChars = 0;
	const appendLine = (line: ScannedLine): boolean => {
		pending.push(line);
		pendingChars += line.text.length;
		return pending.length >= 256 || pendingChars >= 64 * 1024;
	};
	const flush = async (): Promise<void> => {
		if (pending.length === 0) return;
		const matches = await query.matcher.match(pending.map((line) => line.text), context.operation.signal);
		for (const [index, line] of pending.entries()) consumeLine(line, matches[index]);
		pending = [];
		pendingChars = 0;
	};
	if (source !== undefined) {
		for (const line of scannedTextLines(source.text)) {
			if (context.operation.signal.aborted) throw new WorkerTaskAbortedError();
			if (appendLine(line)) await flush();
		}
	} else {
		for await (const result of context.filesystem.content.scanLines(file.ref, file.snapshot)) {
			if (!result.ok) return result;
			if (appendLine(result.value)) await flush();
		}
	}
	await flush();
	return {
		ok: true,
		value: {
			document: source?.document,
			hits: fileHits,
			totalHits,
			totalAnchors,
			matchedTermCount: matchedTerms.size,
			anchors,
		},
	};
}

function createTextHit(
	path: string,
	line: ScannedLine,
	match: LineMatch,
	queryMode: QueryPlan["queryMode"],
): TextHit {
	// 本地和工作线程都以 Unicode 正则匹配，起止位置必在码点边界。
	const byteStart = line.byteStart + Buffer.byteLength(line.text.slice(0, match.start));
	return {
		path,
		line: line.line,
		byteStart,
		byteEnd: byteStart + Buffer.byteLength(line.text.slice(match.start, match.end)),
		matchStart: match.start,
		matchEnd: match.end,
		matchMode: queryMode,
		lineText: line.text,
	};
}

function createLexicalAnchor(
	path: string,
	line: ScannedLine,
	matchedTerms: readonly string[],
	phrase: boolean,
): LexicalTextAnchor {
	return {
		path,
		line: line.line,
		byteStart: line.byteStart,
		byteEnd: line.byteEnd,
		lineText: line.text,
		matchedTerms,
		phrase,
	};
}

function aborted(path: string): ReturnType<typeof fail> {
	return fail("OPERATION_ABORTED", "Operation aborted.", { path });
}
