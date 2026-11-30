import type path from "node:path";

export interface PathIdentity {
	readonly displayPath: string;
	readonly absolutePath: string;
	readonly workspacePath?: string;
}

export type AccessCheckPhase = "lexical" | "canonical" | "parent";

/** 预编译路径规则，并在所有规则之间复用规范化后的路径身份。 */
export class CompiledPathRuleMatcher {
	private readonly rules: readonly CompiledRule[];

	constructor(rules: readonly string[], homeDirectory: string, private readonly paths: typeof path.posix) {
		this.rules = rules.map((rule) => compileRule(rule, homeDirectory, paths));
	}

	match(identity: PathIdentity): string | undefined {
		if (this.rules.length === 0) return undefined;
		const normalized = normalizeIdentity(identity, this.paths);
		for (const rule of this.rules) {
			if (rule.path.length > 0 && identityMatchesRule(normalized, rule)) return rule.source;
		}
		return undefined;
	}
}

interface CompiledRule {
	readonly source: string;
	readonly path: string;
	readonly absolute: boolean;
	readonly directory: boolean;
}

function compileRule(rule: string, homeDirectory: string, paths: typeof path.posix): CompiledRule {
	const expanded = expandHomePath(rule, homeDirectory, paths);
	const directory = /[\\/]$/u.test(expanded);
	const absolute = paths.isAbsolute(expanded);
	const normalized = normalizePath(expanded, paths).replace(/\/+$/u, "");
	return {
		source: rule,
		path: absolute ? normalized : normalized.replace(/^\/+/, ""),
		absolute,
		directory,
	};
}

interface NormalizedPathIdentity {
	readonly displayPath: string;
	readonly absolutePath: string;
	readonly workspacePath?: string;
}

function normalizeIdentity(identity: PathIdentity, paths: typeof path.posix): NormalizedPathIdentity {
	return {
		displayPath: normalizePath(identity.displayPath, paths),
		absolutePath: normalizePath(identity.absolutePath, paths),
		...(identity.workspacePath === undefined ? {} : { workspacePath: normalizePath(identity.workspacePath, paths) }),
	};
}

function identityMatchesRule(identity: NormalizedPathIdentity, rule: CompiledRule): boolean {
	if (rule.absolute) return matchCandidate(identity.absolutePath, rule.path, rule.directory);
	return matchCandidate(identity.displayPath, rule.path, rule.directory)
		|| (identity.workspacePath !== undefined && matchCandidate(identity.workspacePath, rule.path, rule.directory))
		|| matchCandidate(identity.absolutePath, rule.path, rule.directory);
}

function matchCandidate(candidate: string, rule: string, directory: boolean): boolean {
	if (rule.length === 0) return false;
	if (candidate === rule) return true;
	if (directory && candidate.startsWith(`${rule}/`)) return true;
	if (candidate.endsWith(`/${rule}`)) return true;
	return directory && candidate.includes(`/${rule}/`);
}

/** Win32 的单根路径依赖当前盘符，不能独立标识文件。 */
export function isFullyQualifiedPath(value: string, paths: typeof path.posix): boolean {
	return paths.sep === "\\" ? /^(?:[a-z]:[/\\]|[/\\]{2}[^/\\]+[/\\][^/\\]+)/iu.test(value) : paths.isAbsolute(value);
}

export function hasPathSeparator(value: string, paths: typeof path.posix): boolean {
	return paths.sep === "/" ? value.includes("/") : /[/\\]/u.test(value);
}

export function expandHomePath(value: string, homeDirectory: string, paths: typeof path.posix): string {
	if (value === "~") return homeDirectory;
	if (value.startsWith("~/") || paths.sep === "\\" && value.startsWith("~\\")) return paths.join(homeDirectory, value.slice(2));
	return value;
}

export function resolveNativeInputPath(cwd: string, inputPath: string, homeDirectory: string, paths: typeof path.posix): string {
	return paths.resolve(cwd, expandHomePath(inputPath, homeDirectory, paths));
}

/** 仅将 scheme://name/ 归一为挂载根，不改写后代路径。 */
export function normalizeMountRoot(locator: string): string {
	return locator.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/]+)\/$/iu, "$1");
}

export function isValidMountSegment(segment: string): boolean {
	return segment !== "" && segment !== "." && segment !== ".." && !/[\\\0?#%]/u.test(segment);
}

export function normalizeLogicalPath(value: string, paths: typeof path.posix): string {
	return value === "" ? "." : value.split(paths.sep).join("/");
}

/** 返回根内用 / 分隔的相对路径；根本身对应 "."。 */
export function relativePathWithin(root: string, candidate: string, paths: typeof path.posix): string | undefined {
	const relative = paths.relative(root, candidate);
	if (relative === ".." || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) return undefined;
	return normalizeLogicalPath(relative, paths);
}

function normalizePath(value: string, paths: typeof path.posix): string {
	return paths.normalize(value).split(paths.sep).join("/");
}
