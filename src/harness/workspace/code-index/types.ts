import type { Static } from "typebox";
import type { analysisCoverage, analysisStatus, codeNavigation, relationStatus, structureIssue } from "./result-schema.ts";

export interface ByteRange {
	readonly startByte: number;
	readonly endByte: number;
}

/** 行范围为 1-based inclusive，字节范围为 UTF-8 [startByte, endByte)。 */
export interface SourceRange extends ByteRange {
	startLine: number;
	endLine: number;
}

/** 定义作为依赖目标的最强语义证据。 */
export type CodeAuthority = "called" | "referenced" | "defined";

export interface CodeDocument {
	/** 当前工具 scope 内的规范相对路径。 */
	readonly path: string;
	readonly text: string;
	readonly hash: string;
}

export interface CodeAnalysisTarget {
	/** 本次分析的规范相对路径。 */
	readonly path: string;
	/** 需要结构归属的 UTF-8 半开正文范围，空数组表示 related 全局分析。 */
	readonly ranges: readonly ByteRange[];
}

export interface CodeAnalysisInput {
	readonly query: string;
	readonly targets: readonly CodeAnalysisTarget[];
	readonly allowRelated: boolean;
	readonly limit: number;
	readonly signal?: AbortSignal;
	/** 同一次分析内，同一路径始终使用同一份正文快照。 */
	load(path: string): Promise<CodeDocument | undefined>;
	/** 复用调用方的有界语法缓存，不触发额外文件读取。 */
	syntax(document: CodeDocument, signal?: AbortSignal): Promise<SyntaxFileIndex>;
}

interface CodeAnalysisPreparationInput {
	readonly paths: readonly string[];
	readonly signal?: AbortSignal;
}

export type CodeAnalysisStatus = Static<typeof analysisStatus>;

export type CodeFeatureResult<T> =
	| { readonly status: "ok"; readonly value: T }
	| { readonly status: Exclude<CodeAnalysisStatus, "ok"> };

export type CodeAnalysisCoverage = Readonly<Static<typeof analysisCoverage>>;
export type CodeRelationStatus = Readonly<Static<typeof relationStatus>>;

export interface AnalyzedCodeFile {
	readonly analysis: AnalyzedFileIndex<QueryCodeUnit>;
	/** 本次查询选择的增强单元，不进入语法缓存。 */
	readonly selectedIds: readonly string[];
}

export interface CodeFileAnalysis {
	readonly coverage: CodeAnalysisCoverage;
	readonly file?: AnalyzedCodeFile;
}

/** 按目标保留结果，关系在整次查询内归一化。用户取消时返回 undefined。 */
export interface CodeAnalysis {
	readonly results: readonly CodeFileAnalysis[];
}

export type AnalyzeCode = (input: CodeAnalysisInput) => Promise<CodeAnalysis | undefined>;
export type PrepareCodeAnalysis = (input: CodeAnalysisPreparationInput) => Promise<void>;

/** 已通过本次搜索快照校验的关系位置，不代表正文命中。 */
export type CodeNavigation = Readonly<Static<typeof codeNavigation>>;

export interface CodeCallSite extends ByteRange {
	readonly callee: ByteRange;
	readonly lookupByte?: number;
	readonly ownerId?: string;
}

export type CodeStructureIssue = Readonly<Static<typeof structureIssue>>;

export interface CodeSyntaxStructure {
	/** 匿名函数的有界源码上下文，包含直接调用表达式的前缀。 */
	readonly context?: string;
	readonly callable?: true;
	readonly range: SourceRange;
	readonly nameRange?: ByteRange;
	readonly body?: ByteRange;
	readonly hasErrors: boolean;
}

export type CodeSymbolStructure = {
	readonly range: SourceRange;
	readonly parentId?: string;
} & (
	| { readonly type: "document"; readonly selection: ByteRange }
	| { readonly type: "location" }
);

interface CodeUnitBase extends SourceRange {
	id: string;
	path: string;
	kind: string;
	name?: string;
	qualifiedName?: string;
	parentId?: string;
	structureConflict?: "range" | "ambiguous";
	signature?: string;
	/** UTF-8 半开边界，用于判断事实命中是否已由 signature 展示。 */
	declarationEndByte?: number;
}

export interface SyntaxCodeUnit extends CodeUnitBase {
	syntax: CodeSyntaxStructure;
	signature: string;
	declarationEndByte: number;
}

export interface SymbolCodeUnit extends CodeUnitBase {
	symbol: CodeSymbolStructure;
	name: string;
}

/** 合并后保留两种来源，有效的 LSP 符号范围优先。 */
export type IndexedCodeUnit =
	| (SyntaxCodeUnit & { symbol?: CodeSymbolStructure })
	| (SymbolCodeUnit & { syntax?: CodeSyntaxStructure });

interface CodeQueryEvidence {
	authority: CodeAuthority;
	navigation?: CodeNavigation[];
	relationStatus?: CodeRelationStatus;
}

export type QueryCodeUnit = IndexedCodeUnit & CodeQueryEvidence;

export interface AnalyzedFileIndex<Unit extends IndexedCodeUnit = IndexedCodeUnit> {
	readonly path: string;
	readonly status: "parsed" | "unsupported" | "error";
	readonly units: readonly Unit[];
	/** 仅语法分析提供，缺失不代表语法无错。 */
	readonly parseErrors?: readonly SourceRange[];
	readonly callSites?: readonly CodeCallSite[];
}

export type SyntaxFileIndex = AnalyzedFileIndex<SyntaxCodeUnit & { [K in keyof CodeQueryEvidence]?: never }>;
