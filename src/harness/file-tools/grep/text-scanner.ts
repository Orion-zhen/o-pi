import { availableParallelism } from "node:os";

import { createTextTokenMatcher, splitTokens } from "../../code-index/text.ts";
import type { CodeDocument } from "../../code-index/types.ts";
import { languageFromPath } from "../../syntax-tree/grammars.ts";
import type { ScannedLine } from "../../filesystem/contracts/content.ts";
import { scannedTextLines, utf8ByteOffset } from "../../filesystem/services/text.ts";
import type { FsError, FsOperationContext, FsResult } from "../../filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../filesystem/contracts/workspace.ts";
import { fail, mapFsError, type ToolOutcome } from "../shared/result.ts";
import type { LexicalTextAnchor, TextFileEvidence, TextHit } from "./candidates.ts";
import type { GrepDocuments, ScanSource } from "./documents.ts";
import type { ScopeInventory, ScopedFile } from "./inventory.ts";
import type { QueryPlan } from "./query-plan.ts";
import { compactGrepSkippedFiles, createGrepSkippedFiles, recordSkippedFile } from "./skipped.ts";
import type { GrepScopeError, GrepSkippedFiles } from "./types.ts";
import { GrepLineMatcher, type LineMatch } from "./regex-matcher.ts";
import { WorkerTaskAbortedError } from "../../worker-runtime/worker-task-pool.ts";

const MAX_ANCHORS_PER_FILE = 64;
const FILE_SCAN_CONCURRENCY = Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2)));
export const MAX_STORED_TEXT_HITS = 10_000;
export const MAX_STORED_LEXICAL_ANCHORS = 10_000;

export interface TextScanStats {
	readonly searchedFiles: number;
	readonly searchedBytes: number;
	readonly droppedTextHits: number;
	readonly droppedRelatedAnchors: number;
	readonly skipped: GrepSkippedFiles;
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
	readonly fileEvidence: readonly TextFileEvidence[];
	readonly stats: TextScanStats;
	readonly scopeErrors: readonly GrepScopeError[];
}

export interface TextScannerContext {
	readonly filesystem: WorkspaceFileSystem;
	readonly operation: FsOperationContext;
	readonly documents?: GrepDocuments;
}

interface PreparedTextQuery {
	readonly queryMode: QueryPlan["queryMode"];
	readonly matcher: GrepLineMatcher;
	readonly queryTerms: readonly string[];
	readonly matchTerms: (line: string) => readonly string[];
	readonly phrase: string;
}

interface FileScanSuccess {
	readonly document: CodeDocument | undefined;
	readonly hits: TextHit[];
	readonly totalHits: number;
	readonly evidence: TextFileEvidence;
	readonly totalAnchors: number;
}

/** 通过 filesystem line scan 产生 regex/literal 事实命中，并同步收集零命中回退所需的有界词法证据。 */
export async function scanInventoryText(
	inventory: ScopeInventory,
	plan: Pick<QueryPlan, "queryMode" | "regex" | "targetTerms" | "targetQuery">,
	context: TextScannerContext,
): Promise<ToolOutcome<TextScanResult>> {
	const matcher = new GrepLineMatcher(plan.regex, plan.queryMode === "literal");
	try {
		return await scanText(inventory, prepareTextQuery(plan, matcher), context);
	} catch (error) {
		if (context.operation.signal.aborted || error instanceof WorkerTaskAbortedError) return aborted(inventory.scopes[0].input);
		throw error;
	} finally {
		matcher.dispose();
	}
}

async function scanText(inventory: ScopeInventory, query: PreparedTextQuery, context: TextScannerContext): Promise<ToolOutcome<TextScanResult>> {
	const hits: TextHit[] = [];
	const fileEvidence: TextFileEvidence[] = [];
	const codeEvidence = new Map<string, { document: CodeDocument | undefined; hits: number; priority: number }>();
	const scopeErrors: GrepScopeError[] = [];
	const skipped = createGrepSkippedFiles();
	let searchedFiles = 0;
	let searchedBytes = 0;
	let totalHits = 0;
	let storedAnchors = 0;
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
				if (file.explicitFile) scopeErrors.push(scopeError(file, mapFsError(scanned.error, { notFound: "file", path: file.path })));
				else if (!recordSkippedFile(skipped, scanned.error)) return mapFsError(scanned.error, { path: file.path });
				continue;
			}
			searchedFiles += 1;
			searchedBytes += file.snapshot.sizeBytes;
			totalHits += scanned.value.totalHits;
			const retainedHits = scanned.value.hits.slice(0, Math.max(0, MAX_STORED_TEXT_HITS - hits.length));
			hits.push(...retainedHits);
			droppedTextHits += scanned.value.totalHits - retainedHits.length;
			const retainedAnchors = scanned.value.evidence.anchors.slice(0, Math.max(0, MAX_STORED_LEXICAL_ANCHORS - storedAnchors));
			const evidence = { ...scanned.value.evidence, anchors: retainedAnchors };
			fileEvidence.push(evidence);
			if (languageFromPath(file.path) !== "text") {
				const exact = (codeEvidence.get(file.path)?.hits ?? 0) + retainedHits.length;
				const phrases = retainedAnchors.filter(anchor => anchor.phrase).length;
				const priority = exact * 1_000_000 + phrases * 100_000 + evidence.matchedTerms.length * 10_000;
				codeEvidence.set(file.path, { document: scanned.value.document, hits: exact, priority });
			}
			storedAnchors += retainedAnchors.length;
			droppedRelatedAnchors += scanned.value.totalAnchors - retainedAnchors.length;
		}
	}
	if (totalHits > 0) context.documents?.retain(new Set(hits.map((hit) => hit.path)));

	const analysisFiles = inventory.files.flatMap(({ path, snapshot }) => {
		const evidence = codeEvidence.get(path);
		if (!evidence || (totalHits > 0 && evidence.hits === 0)) return [];
		return [{ path, size: snapshot.sizeBytes, document: evidence.document, priority: evidence.priority }];
	}).sort((a, b) => b.priority - a.priority || a.size - b.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return {
		analysisFiles,
		hits,
		totalHits,
		fileEvidence,
		stats: {
			searchedFiles,
			searchedBytes,
			droppedTextHits,
			droppedRelatedAnchors,
			skipped: compactGrepSkippedFiles(skipped),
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
	if (context.documents?.eligible(file.path)) {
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
				const hit = createTextHit(file.path, line, match, query.queryMode);
				if (hit !== undefined) fileHits.push(hit);
			}
		}
		const lineTerms = query.matchTerms(line.text);
		for (const term of lineTerms) matchedTerms.add(term);
		const hasPhrase = query.phrase.length > 0
			&& line.text.toLocaleLowerCase().includes(query.phrase);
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
		const opened = await context.filesystem.content.scanLines(file.ref, file.snapshot);
		if (!opened.ok) return opened;
		let failure: FsError | undefined;
		try {
			for await (const result of opened.value) {
				if (!result.ok) {
					failure = result.error;
					break;
				}
				if (appendLine(result.value)) await flush();
			}
		} finally {
			await opened.value.close();
		}
		if (failure !== undefined) return { ok: false, error: failure };
	}
	await flush();
	return {
		ok: true,
		value: {
			document: source?.document,
			hits: fileHits,
			totalHits,
			totalAnchors,
			evidence: {
				path: file.path,
				matchedTerms: query.queryTerms.filter((term) => matchedTerms.has(term)),
				anchors,
			},
		},
	};
}

function prepareTextQuery(
	plan: Pick<QueryPlan, "queryMode" | "regex" | "targetTerms" | "targetQuery">,
	matcher: GrepLineMatcher,
): PreparedTextQuery {
	const queryTerms = uniqueLowerTerms(plan.targetTerms.flatMap(splitTokens));
	return {
		queryMode: plan.queryMode,
		matcher,
		queryTerms,
		matchTerms: createTextTokenMatcher(queryTerms),
		phrase: plan.targetQuery.trim().toLocaleLowerCase(),
	};
}

function createTextHit(
	path: string,
	line: ScannedLine,
	match: LineMatch,
	queryMode: QueryPlan["queryMode"],
): TextHit | undefined {
	const startByte = utf8ByteOffset(line.text, match.start);
	const endByte = utf8ByteOffset(line.text, match.end);
	if (startByte === undefined || endByte === undefined) return undefined;
	return {
		path,
		line: line.line,
		byteStart: line.byteStart + startByte,
		byteEnd: line.byteStart + endByte,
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
		matchedTerms: [...matchedTerms],
		phrase,
	};
}

function uniqueLowerTerms(terms: readonly string[]): string[] {
	return [...new Set(terms.map((term) => term.toLocaleLowerCase()).filter((term) => term.length > 0))];
}

function scopeError(file: ScopedFile, failure: ReturnType<typeof fail>): GrepScopeError {
	return { path: file.scopeInput, error: failure.error };
}


function aborted(path: string): ReturnType<typeof fail> {
	return fail("OPERATION_ABORTED", "Operation aborted.", { path });
}
