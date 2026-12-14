import { IncompleteBashAnalysis, UNKNOWN_DIRECTORY, UNSET, readVariable, type BashAnalysisContext, type KnownValue, type ResolvedShellValue } from "./branches.ts";
import { expandShellWord } from "../../../../platform/syntax-tree/bash.ts";
import { isPlainPathField } from "./simple-expansion.ts";
import type { ShellArg, GeneratedFile } from "../../types.ts";
import { NUMERIC_FIELD } from "./syntax.ts";
import { isUnmappedBashPath, normalizeTargetPath, rulePath } from "../path.ts";

// NUL 不可能出现在 shell 参数中，用作不可由输入伪造的内部路径根。
export const TEMPORARY_DIRECTORY_PATH = "\0temporary-directory";
export const TEMPORARY_FILE_PATH = "\0temporary-file";
const TEMPORARY_PATH_DISPLAY = "<temporary>";
export const MAX_EXPANDED_FIELDS = 4096;
export const MAX_BINDING_LENGTH = 65536;
export const DEFAULT_IFS = " \t\n";

type PathContext = Pick<BashAnalysisContext, "pathApi" | "isTemporaryPath">;
type Variables = BashAnalysisContext["variables"];

export function isPositionalVariable(key: string): boolean {
	return key === "#" || /^[1-9]\d*$/u.test(key);
}

export function clearPositionalVariables(variables: Variables): void {
	for (const key of variables.keys()) if (isPositionalVariable(key)) variables.delete(key);
}

export function restorePositionalVariables(variables: Variables, caller: Variables): void {
	clearPositionalVariables(variables);
	for (const [key, value] of caller) if (isPositionalVariable(key)) variables.set(key, value);
}

export function setPositionalVariables(variables: Variables, args: readonly ShellArg[]): void {
	clearPositionalVariables(variables);
	if (args.every(v => typeof v === "string")) variables.set("#", shellArgumentValue(String(args.length)));
	for (const [index, value] of args.entries()) {
		if (typeof value !== "string") break;
		variables.set(String(index + 1), shellArgumentValue(value));
	}
}

export function positionalValues(context: BashAnalysisContext): string[] | undefined {
	const count = plainParameter("#", context)?.value;
	if (count === undefined) return;
	if (Number(count) > MAX_EXPANDED_FIELDS) throw new IncompleteBashAnalysis();
	const args: string[] = [];
	for (let i = 1; i <= Number(count); i++) {
		const value = plainParameter(String(i), context)?.value;
		if (value === undefined || value.includes("\0")) return;
		args.push(value);
	}
	return args;
}

export function shellArgumentValue(value: string): ResolvedShellValue {
	return { value, temporary: isSyntheticTemporaryPath(value) };
}

export function allDefined<T>(values: Array<T | undefined>): values is T[] {
	return values.every((value) => value !== undefined);
}

export function singleValue<T>(values: readonly T[]): T | undefined {
	return values.length === 1 ? values[0] : undefined;
}

export function resolvePath(
	input: ResolvedShellValue,
	cwd: ResolvedShellValue,
	context: PathContext,
): ResolvedShellValue | undefined {
	if (input.temporary && isSyntheticTemporaryValue(input.value)) return normalizeSyntheticTemporaryPath(input.value, context);
	if (input.value.startsWith("skill://")) return { value: input.value, temporary: false };
	if (isUnmappedBashPath(input.value, context.pathApi)) return undefined;
	if (context.pathApi.isAbsolute(input.value)) return resolvedConcretePath(input.value, cwd.value, context);
	if (cwd.value === UNKNOWN_DIRECTORY.value) return undefined;
	if (cwd.temporary && isSyntheticTemporaryValue(cwd.value)) {
		return isSyntheticTemporaryDirectory(cwd.value)
			? normalizeSyntheticTemporaryPath(`${cwd.value}/${input.value}`, context)
			: undefined;
	}
	return resolvedConcretePath(input.value, cwd.value, context);
}

interface PathCandidate {
	value: string;
	generated?: GeneratedFile;
	temporary: boolean;
}

export function resolvePathCandidates(input: ResolvedShellValue, cwd: ResolvedShellValue, context: PathContext): Array<PathCandidate | undefined> {
	if (input.value.includes(NUMERIC_FIELD)) return [numericPathCandidate(input, cwd, context)];
	if (input.fileDirectory === undefined) return [resolvePath(input, cwd, context)];
	const suffix = input.value.slice(TEMPORARY_FILE_PATH.length);
	const value = context.pathApi.join(input.fileDirectory, `<generated>${suffix}`);
	const generated = { value, generated: { directory: input.fileDirectory }, temporary: input.temporary || context.isTemporaryPath(value) };
	// 空文件名不能成为写入目标。拼接后非空的另一种结果按当前目录解析。
	if (suffix === "") return [generated];
	return [generated, resolvePath({ value: suffix, temporary: false }, cwd, context)];
}

function numericPathCandidate(input: ResolvedShellValue, cwd: ResolvedShellValue, context: PathContext): PathCandidate | undefined {
	if (context.pathApi.dirname(input.value).includes(NUMERIC_FIELD) || input.value.startsWith("skill://")) return undefined;
	const target = resolvePath(input, cwd, context);
	if (target === undefined || isSyntheticTemporaryPath(target.value)) return undefined;
	if ([input.value, target.value].some((value) => /[*?[\]{}()<>`]/u.test(value))) return undefined;
	const [prefix, suffix, extra] = context.pathApi.basename(target.value).split(NUMERIC_FIELD);
	if (prefix === undefined || suffix === undefined || extra !== undefined) return undefined;
	return {
		value: target.value.replace(NUMERIC_FIELD, "<number>"),
		generated: { directory: rulePath(context.pathApi.dirname(target.value), context.pathApi), name: { prefix, suffix } },
		temporary: target.temporary,
	};
}

function resolvedConcretePath(value: string, cwd: string, context: PathContext): ResolvedShellValue {
	const normalized = normalizeTargetPath(value, cwd, context.pathApi);
	return { value: normalized, temporary: context.isTemporaryPath(normalized) };
}

function normalizeSyntheticTemporaryPath(value: string, context: PathContext): ResolvedShellValue | undefined {
	if (value === TEMPORARY_FILE_PATH) return { value, temporary: true };
	if (!isSyntheticTemporaryDirectory(value)) return undefined;
	const suffix = value.slice(TEMPORARY_DIRECTORY_PATH.length);
	const segments: string[] = [];
	for (const segment of suffix.split(context.pathApi.sep === "\\" ? /[/\\]/u : "/")) {
		if (segment.length === 0 || segment === ".") continue;
		if (segment === "..") {
			if (segments.length === 0) return undefined;
			segments.pop();
			continue;
		}
		if (segment === TEMPORARY_DIRECTORY_PATH) return undefined;
		segments.push(segment);
	}
	return {
		value: segments.length === 0 ? TEMPORARY_DIRECTORY_PATH : `${TEMPORARY_DIRECTORY_PATH}/${segments.join("/")}`,
		temporary: true,
	};
}

export function isSyntheticTemporaryPath(value: string): boolean {
	return value === TEMPORARY_FILE_PATH || isSyntheticTemporaryDirectory(value);
}

function isSyntheticTemporaryValue(value: string): boolean {
	return value.startsWith(TEMPORARY_FILE_PATH) || value.startsWith(TEMPORARY_DIRECTORY_PATH);
}

function isSyntheticTemporaryDirectory(value: string): boolean {
	return value === TEMPORARY_DIRECTORY_PATH || value.startsWith(`${TEMPORARY_DIRECTORY_PATH}/`);
}

export function displayTemporaryPath(value: string): string {
	if (value === TEMPORARY_FILE_PATH) return TEMPORARY_PATH_DISPLAY;
	return isSyntheticTemporaryDirectory(value)
		? `${TEMPORARY_PATH_DISPLAY}${value.slice(TEMPORARY_DIRECTORY_PATH.length)}`
		: value;
}

export type WordUse = "argument" | "pattern" | "assignment" | "redirect" | "numeric-redirect";

export function hasDefaultIFS(context: BashAnalysisContext): boolean {
	return context.plainBindings && plainParameter("IFS", context)?.value === DEFAULT_IFS;
}

export function resolveShellToken(
	source: string,
	context: BashAnalysisContext,
	use: WordUse,
): ResolvedShellValue | undefined {
	let temporary = false;
	let fileDirectory: string | undefined;
	const tilde = source.startsWith("~");
	// 赋值右侧的冒号还可能引入另一个波浪号展开。
	if (tilde && (use === "assignment" && source.includes(":~") || /[<>()]/u.test(source))) return undefined;
	const redirect = use === "redirect" || use === "numeric-redirect";
	const plainPaths = use === "redirect" && context.plainBindings && context.pathApi.sep === "/";
	const defaultIFS = use === "numeric-redirect" || redirect && hasDefaultIFS(context);
	let bare = false;
	const decoded = expandShellWord(source, {
		ansiQuotes: context.bash,
		allowGlob: use !== "argument" && !tilde,
		resolveHome: () => absoluteHome(context),
		resolveExpansion(text, start, prefix, quoted) {
			if (!quoted && use !== "assignment" && !defaultIFS) return;
			const unknown = plainPaths && quoted && !prefix ? UNKNOWN_DIRECTORY : undefined;
			const expansion = resolveVariableExpansion(text, start, context, unknown);
			if (!expansion) return;
			if (!quoted && redirect) {
				bare = true;
				if (expansion.value.value !== NUMERIC_FIELD && !(plainPaths && isPlainPathField(expansion.value.value))) return;
			}
			if (expansion.value.temporary || expansion.value.fileDirectory !== undefined) {
				if (prefix.length > 0 || temporary) return undefined;
				temporary = true;
				fileDirectory = expansion.value.fileDirectory;
			}
			return { value: expansion.value.value, end: expansion.end };
		},
	});
	if (!decoded) return;
	const { value: result, glob } = decoded;
	if (bare && (glob || tilde && source.includes(":~"))) return;
	if (result.startsWith(UNKNOWN_DIRECTORY.value) && (decoded.expansions !== 1 || glob)) return;
	if (redirect && glob && isUnmappedBashPath(result, context.pathApi)) return;
	if (result.includes(NUMERIC_FIELD)) {
		return fileDirectory !== undefined || isSyntheticTemporaryValue(result) ? undefined : { value: result, temporary: false };
	}
	if (!temporary) return { value: result, temporary: false };
	if (fileDirectory !== undefined && result.startsWith(TEMPORARY_FILE_PATH)) {
		const suffix = result.slice(TEMPORARY_FILE_PATH.length);
		if (/[/\\\0*?[{}]/u.test(suffix)) return undefined;
		return { value: result, temporary: suffix === "", fileDirectory };
	}
	if (isSyntheticTemporaryValue(result)) return normalizeSyntheticTemporaryPath(result, context);
	return context.pathApi.isAbsolute(result) ? resolvePath({ value: result, temporary: false }, UNKNOWN_DIRECTORY, context) : undefined;
}

function resolveVariableExpansion(
	source: string,
	start: number,
	context: BashAnalysisContext,
	unknownScalar: ResolvedShellValue | undefined,
): { value: ResolvedShellValue; end: number } | undefined {
	const pattern = source[start + 1] === "{" ? /^\$\{([A-Za-z_]\w*|\d+|[$?])(.*?)\}/u : /^\$([A-Za-z_]\w*|[0-9$?])/u;
	const match = pattern.exec(source.slice(start));
	const name = match?.[1];
	if (!match || !name) return;
	const end = start + match[0].length - 1;
	const modifier = match[2] ?? "";
	if (name === "$" || name === "?") return modifier ? undefined : { value: shellArgumentValue(NUMERIC_FIELD), end };
	if (modifier.includes("{") || modifier.includes("\\")) return;
	const stored = variableValue(name, context);
	const index = /^\[(0|[1-9]\d*)\]$/u.exec(modifier)?.[1];
	if (index !== undefined && stored && stored !== UNSET && stored.elements) {
		const item = stored.elements[Number(index)];
		return item === undefined ? undefined : { value: shellArgumentValue(item), end };
	}
	const value = parameterValue(stored, modifier, context) ?? (!modifier && !/^\d/u.test(name) ? unknownScalar : undefined);
	return value === undefined ? undefined : { value, end };
}

function variableValue(name: string, context: BashAnalysisContext): KnownValue | undefined {
	if (name === "PWD") {
		const cwd = singleValue(context.cwd);
		return cwd?.value === UNKNOWN_DIRECTORY.value ? undefined : cwd;
	}
	const variable = readVariable(name, context);
	return variable === UNSET || (variable !== undefined && !("choices" in variable)) ? variable : undefined;
}

export function absoluteHome(context: BashAnalysisContext): string | undefined {
	const home = variableValue("HOME", context);
	return home !== undefined && home !== UNSET && !home.value.includes("\0") && context.pathApi.isAbsolute(home.value) && !isUnmappedBashPath(home.value, context.pathApi)
		? home.value : undefined;
}

export function plainParameter(name: string, context: BashAnalysisContext): ResolvedShellValue | undefined {
	const value = variableValue(name, context);
	return value === UNSET ? { value: "", temporary: false } : value;
}

function parameterValue(value: KnownValue | undefined, modifier: string, context: BashAnalysisContext): ResolvedShellValue | undefined {
	if (value === undefined) return undefined;
	if (value !== UNSET && value.fileDirectory !== undefined && modifier !== "") return undefined;
	if (value !== UNSET && preservesKnownValue(modifier, value)) return value;
	if (value === UNSET && modifier === "") return { value: "", temporary: false };
	const operator = /^(:?[-+])/u.exec(modifier)?.[1];
	if (operator) {
		if (operator.endsWith("+") && value !== UNSET && (value.temporary || value.value.includes("\0"))) return;
		const absent = value === UNSET || operator.startsWith(":") && value.value === "";
		if (operator.endsWith("+") && absent) return shellArgumentValue("");
		const fallback = modifier.slice(operator.length);
		if (/^\$[a-zA-Z_][a-zA-Z_0-9]*$/u.test(fallback)) return plainParameter(fallback.slice(1), context);
		return /^[\p{L}\p{M}\p{N}_./-]*$/u.test(fallback) ? { value: fallback, temporary: false } : undefined;
	}
	if (value === UNSET || value.temporary || value.value.includes("\0")) return undefined;
	if (modifier === "##*/") return { value: value.value.slice(value.value.lastIndexOf("/") + 1), temporary: false };
	const trim = modifier.match(/^(#{1,2}|%{1,2})([\w./-]+)$/u);
	const literal = trim?.[2];
	if (literal === undefined) return undefined;
	const text = value.value;
	if (modifier.startsWith("#") && text.startsWith(literal)) return { value: text.slice(literal.length), temporary: false };
	if (modifier.startsWith("%") && text.endsWith(literal)) return { value: text.slice(0, -literal.length), temporary: false };
	return value;
}

function preservesKnownValue(modifier: string, value: ResolvedShellValue): boolean {
	if (modifier.length === 0) return true;
	if (value.value.length === 0) return modifier.startsWith("?") || modifier.startsWith("-");
	return modifier.startsWith("?") || modifier.startsWith(":?")
		|| modifier.startsWith("-") || modifier.startsWith(":-")
		|| modifier.startsWith("=") || modifier.startsWith(":=");
}
