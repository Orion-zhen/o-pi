import type { WorkspaceSymbol } from "vscode-languageserver-protocol";

import type { CodeAnalysisStatus, CodeAnalysisTarget } from "../../code-index/types.ts";
import type { LspClient } from "../client/client.ts";
import { combinedStatus, type AnalysisRequests } from "./requests.ts";
import {
	normalizeSymbolText,
	qualifiedSymbolName,
	workspaceSymbolLocation,
	workspaceSymbolSeed,
	type WorkspaceSymbolSeed,
} from "./symbols.ts";
import type { LspFileRoute } from "../types.ts";
import type { LspWorkspace } from "../manager/workspace.ts";
import { fileUriToPath, workspaceRelativePath } from "../protocol/uri.ts";

const RESOLVE_CONCURRENCY = 4;

export interface RoutedTarget {
	readonly target: CodeAnalysisTarget;
	readonly route: LspFileRoute;
}

export interface WorkspaceSymbolFile {
	readonly path: string;
	readonly client: LspClient;
	readonly languageId: string;
	status: CodeAnalysisStatus;
}

interface SymbolHit {
	readonly file: WorkspaceSymbolFile;
	readonly seed: WorkspaceSymbolSeed;
}

type SymbolCandidate =
	| ({ kind: "complete" } & SymbolHit)
	| { kind: "resolve"; file: WorkspaceSymbolFile; symbol: WorkspaceSymbol };

/** 候选始终绑定所属文件，查询和解析失败只更新该文件的覆盖状态。 */
export async function resolveWorkspaceSymbolSeeds(
	workspace: LspWorkspace, query: string, routes: readonly RoutedTarget[], requests: AnalysisRequests,
) {
	const { root } = workspace;
	const config = workspace.config.grep;
	const byServer = Map.groupBy(routes, ({ route }) => route.server);
	const groups = workspace.config.servers.flatMap(server => {
		const targets = byServer.get(server);
		return targets ? [{ client: workspace.client(server), targets }] : [];
	});
	const serverResults = await Promise.all(groups.map(async ({ client, targets }) => ({
		client, targets, result: await client.workspaceSymbols(query, requests.signal),
	})));
	const owners = new Map<string, WorkspaceSymbolFile>();
	const candidates: SymbolCandidate[] = [];
	const seenRaw = new Set<string>();
	for (const { client, targets, result } of serverResults) {
		for (const { target: { path }, route: { languageId } } of targets) {
			owners.set(path, { path, languageId, client, status: result.status });
		}
		if (result.status !== "ok") continue;
		for (const symbol of result.value) {
			if (requests.signal.aborted) break;
			if (workspaceSymbolLocation(symbol) !== undefined) {
				const hit = ownedHit(client, symbol);
				if (!hit) continue;
				const key = symbolHitKey(hit.seed);
				if (seenRaw.has(key)) continue;
				seenRaw.add(key);
				candidates.push({ kind: "complete", ...hit });
			} else {
				const relative = relativePathForUri(root, symbol.location.uri);
				const file = relative === undefined ? undefined : owners.get(relative);
				if (file?.client === client) candidates.push({ kind: "resolve", file, symbol });
			}
		}
	}

	candidates.sort((left, right) => symbolCandidatePriority(query, left) - symbolCandidatePriority(query, right));
	const accepted: SymbolHit[] = [];
	const seenHits = new Set<string>();
	let exactLeafCount = 0;
	let index = 0;
	while (accepted.length < config.max_symbols && index < candidates.length && !requests.signal.aborted) {
		const size = Math.min(RESOLVE_CONCURRENCY, config.max_symbols - accepted.length);
		const batch = candidates.slice(index, index + size);
		index += batch.length;
		const resolved = await Promise.all(batch.map(async candidate => {
			if (candidate.kind === "complete") return candidate;
			const { file, symbol } = candidate;
			const result = await file.client.resolveWorkspaceSymbol(symbol, requests.signal);
			if (result.status === "ok") {
				const hit = ownedHit(file.client, result.value);
				if (hit) return hit;
			}
			file.status = combinedStatus([file.status, result.status === "ok" ? "unavailable" : result.status]);
		}));
		for (const hit of resolved) {
			if (!hit) continue;
			const exactLeaf = isExactLeafQuery(query, hit.seed);
			if (exactLeaf && exactLeafCount >= config.max_exact_leaf_symbols) {
				markSkipped(hit.file);
				continue;
			}
			const key = symbolHitKey(hit.seed);
			if (seenHits.has(key)) continue;
			seenHits.add(key);
			accepted.push(hit);
			if (exactLeaf) exactLeafCount += 1;
		}
	}
	for (const candidate of candidates.slice(index)) markSkipped(candidate.file);
	return { hits: accepted, files: owners.values() };

	function ownedHit(client: LspClient, symbol: WorkspaceSymbol): SymbolHit | undefined {
		const seed = workspaceSymbolSeed(root, query, symbol);
		if (!seed) return undefined;
		const file = owners.get(seed.path);
		return file?.client === client ? { file, seed } : undefined;
	}
}

function markSkipped(file: WorkspaceSymbolFile): void {
	if (file.status === "ok") file.status = "skipped";
}

function relativePathForUri(root: string, uri: string): string | undefined {
	const filePath = fileUriToPath(uri);
	return filePath === undefined ? undefined : workspaceRelativePath(root, filePath);
}

function symbolCandidatePriority(query: string, candidate: SymbolCandidate): number {
	const name = candidate.kind === "complete" ? symbolLeaf(candidate.seed.symbol) : symbolLeaf(candidate.symbol.name);
	const qualifiedName = candidate.kind === "complete" ? candidate.seed.qualified_symbol : qualifiedSymbolName(candidate.symbol);
	const qualified = qualifiedName === undefined ? undefined : normalizeSymbolText(qualifiedName);
	const target = normalizeSymbolText(query);
	if (qualified === target) return 0;
	if (name === target) return 1;
	if (name.startsWith(target)) return 2;
	return 3;
}

function isExactLeafQuery(query: string, seed: WorkspaceSymbolSeed): boolean {
	return !/[.:#]/u.test(query) && symbolLeaf(seed.symbol) === normalizeSymbolText(query);
}

function symbolLeaf(value: string): string {
	const normalized = normalizeSymbolText(value);
	return normalized.slice(normalized.lastIndexOf(".") + 1);
}

function symbolHitKey(hit: WorkspaceSymbolSeed): string {
	return [hit.path, hit.range.start.line, hit.range.end.line, hit.symbol].join("\0");
}
