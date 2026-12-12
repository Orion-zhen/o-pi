import type { SyntaxFileIndex, CodeDocument } from "../../../../workspace/code-index/types.ts";
import type { TextContent } from "../../../../workspace/filesystem/contracts/content.ts";
import type { FsResult } from "../../../../workspace/filesystem/contracts/result.ts";
import type { WorkspaceFileSystem } from "../../../../workspace/filesystem/contracts/workspace.ts";
import { languageFromPath } from "../../../../platform/syntax-tree/grammars.ts";
import type { GrepContentCacheLease } from "../scan/content-cache.ts";
import type { ScopeInventory, ScopedFile } from "../scan/inventory.ts";
import { GrepSyntax, type ParsedGrepDocument } from "./syntax.ts";

export interface ScanSource {
	readonly text: string;
	readonly document: CodeDocument | undefined;
}

interface SyntaxTask {
	readonly signal: AbortSignal;
	readonly pending: Promise<SyntaxFileIndex>;
}

/** 本次搜索统一加载稳定正文，并共享未取消的语法任务。 */
export class GrepDocuments {
	private readonly files = new Map<string, ScopedFile | undefined>();
	private readonly contents = new Map<string, Promise<FsResult<ScanSource>>>();
	private readonly analyses = new Map<string, SyntaxTask>();

	constructor(
		inventory: ScopeInventory,
		private readonly filesystem: WorkspaceFileSystem,
		private readonly contentCache: GrepContentCacheLease,
		readonly maxFileBytes: number,
		private readonly parser: GrepSyntax,
		private readonly signal: AbortSignal,
	) {
		// 展示路径相同的不同文件仍逐个扫描，但不能共用按路径索引的分析快照。
		for (const file of inventory.files) {
			const eligible = !this.files.has(file.path) && file.snapshot.sizeBytes <= maxFileBytes && languageFromPath(file.path) !== "text";
			this.files.set(file.path, eligible ? file : undefined);
		}
	}

	eligible(path: string): boolean {
		return this.files.get(path) !== undefined;
	}

	source(file: ScopedFile): Promise<FsResult<ScanSource>> {
		let pending = this.contents.get(file.path);
		if (pending === undefined) {
			pending = this.readText(file).then(loaded => {
				if (!loaded.ok) return loaded;
				const { text, hash } = loaded.value;
				const document = /\r(?!\n)/u.test(text) ? undefined : { path: file.path, text, hash };
				return { ok: true, value: { text, document } };
			});
			this.contents.set(file.path, pending);
		}
		return pending;
	}

	retain(paths: ReadonlySet<string>): void {
		for (const path of this.contents.keys()) if (!paths.has(path)) this.contents.delete(path);
	}

	async load(path: string): Promise<CodeDocument | undefined> {
		const file = this.files.get(path);
		if (file === undefined) return undefined;
		const loaded = await this.source(file);
		return loaded.ok ? loaded.value.document : undefined;
	}

	async syntax(document: CodeDocument, signal = this.signal): Promise<SyntaxFileIndex> {
		const existing = this.analyses.get(document.path);
		if (existing !== undefined && !existing.signal.aborted) return existing.pending;
		const pending = this.parser.analyze([document], this.filesystem.identity, signal).then(([parsed]) => {
			if (parsed === undefined) throw new Error("Missing syntax analysis");
			return parsed.analysis;
		});
		const task = { signal, pending };
		this.analyses.set(document.path, task);
		try {
			return await pending;
		} catch (error) {
			if (this.analyses.get(document.path) === task) this.analyses.delete(document.path);
			throw error;
		}
	}

	async analyze(documents: readonly CodeDocument[]): Promise<ParsedGrepDocument<SyntaxFileIndex>[]> {
		const pending: CodeDocument[] = [];
		const existing: Array<Promise<ParsedGrepDocument<SyntaxFileIndex>>> = [];
		for (const document of documents) {
			const task = this.analyses.get(document.path);
			if (task !== undefined && !task.signal.aborted) existing.push(task.pending.then((analysis) => ({ document, analysis })));
			else pending.push(document);
		}
		const fresh = await this.parser.analyze(pending, this.filesystem.identity, this.signal);
		for (const { document, analysis } of fresh) this.analyses.set(document.path, { signal: this.signal, pending: Promise.resolve(analysis) });
		return [...fresh, ...await Promise.all(existing)];
	}

	private async readText(file: ScopedFile): Promise<FsResult<TextContent>> {
		const cached = await this.contentCache.get(file, this.filesystem, { signal: this.signal });
		if (cached !== undefined) return { ok: true, value: cached };
		const loaded = await this.filesystem.content.readText(file.ref, { maxBytes: this.maxFileBytes, expectedSnapshot: file.snapshot });
		if (loaded.ok) this.contentCache.set(file, this.filesystem, loaded.value);
		return loaded;
	}
}
