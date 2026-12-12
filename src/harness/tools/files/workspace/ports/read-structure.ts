import path from "node:path";
import type { AnalyzedFileIndex } from "../../../../workspace/code-index/types.ts";
import { mergeCodeStructure } from "../../../../workspace/code-index/units/structure.ts";
import type { LspFileOperations } from "../../../../workspace/lsp/file-operations.ts";
import type { ReadStructureSource } from "../../read/ports.ts";
import { readStructureContext } from "../../read/structure.ts";
import type { FileToolsInvocation } from "../../runtime/host.ts";

/** 同次 read 的范围和预算重算复用一份组合索引，不重新读取正文。 */
export function createReadStructureSource(invocation: FileToolsInvocation, lsp: LspFileOperations | undefined): ReadStructureSource {
	const bridge = invocation.nativeBridge;
	const root = bridge.rootIdentity;
	const maxSymbols = invocation.limits.read_outline_symbols;
	let pending: Promise<AnalyzedFileIndex | undefined> | undefined;
	return {
		async context(input) {
			if (!input.partial && maxSymbols === 0) return undefined;
			pending ??= analyze();
			const analysis = await pending;
			return analysis === undefined ? undefined : readStructureContext(analysis, input, maxSymbols);

			async function analyze(): Promise<AnalyzedFileIndex | undefined> {
				if (Buffer.byteLength(input.content) > invocation.limits.grep_ast_max_file_bytes || /\r(?!\n)/u.test(input.content)) return undefined;
				const file = input.file.workspacePath === undefined ? undefined : bridge.getNativeIdentity(input.file);
				const sourcePath = file === undefined ? input.file.displayPath : path.relative(root.canonicalPath, file.canonicalPath).replaceAll(path.sep, "/");
				const semantic = file === undefined || !lsp ? undefined : await lsp.documentAnalysis({
					content: input.content, workspaceRoot: root.canonicalPath, filePath: file.canonicalPath,
					signal: input.signal,
				}).catch(() => undefined);
				const { analyzeCodeFile } = await import("../../../../workspace/code-index/parser.ts");
				const syntax = await analyzeCodeFile(sourcePath, input.content, input.signal);
				return mergeCodeStructure(syntax, semantic);
			}
		},
	};
}
