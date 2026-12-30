import path from "node:path";
import picomatch from "picomatch";
import { ConfigError } from "../../../config/loader.ts";
import { isFullyQualifiedPath } from "../../../platform/storage/paths.ts";
import { ENV_AGENT_DIR } from "../../../platform/storage/agent-paths.ts";
import type { ShellUnit, GeneratedFile, NumericFileName, PathGlob } from "../types.ts";
import type { Match } from "./command-match.ts";

const globOptions = { dot: true, nonegate: true };

interface GlobVariables {
	paths: typeof path;
	homeDirectory: string;
	agentDirectory: string;
	bindings: Array<[name: string, glob: PathGlob]>;
}

// 仅展开首个完整路径段。变量的值不再参与变量展开或 glob 解析。
export function resolvePathGlobs(patterns: string[], { paths, homeDirectory, agentDirectory, bindings }: GlobVariables): PathGlob[] {
	const result: PathGlob[] = [];
	const flavor = paths.sep === "\\" ? "win32" : "posix";
	for (const pattern of patterns) {
		const head = /^(?:%[\w()]+%|\$\{(?:env:)?[A-Za-z_][\w()]*\}|\$(?:env:)?[A-Za-z_]\w*)(?=[/\\]|$)/iu.exec(pattern)?.[0];
		if (head === undefined) {
			result.push({ flavor, pattern: pattern.replaceAll("\\", "/") });
			continue;
		}
		const windows = head.startsWith("%");
		if (windows && paths.sep !== "\\") continue;
		const reference = windows ? head.slice(1, -1) : head.startsWith("${") ? head.slice(2, -1) : head.slice(1);
		const name = reference.replace(/^env:/iu, "");
		const glob: PathGlob = { flavor, pattern: pattern.slice(head.length).replaceAll("\\", "/") || "/" };
		if (name === "HOME") glob.directory = approvalGlobDirectory(name, homeDirectory, paths);
		else if (name === ENV_AGENT_DIR) glob.directory = agentDirectory;
		else bindings.push([name, glob]);
		result.push(glob);
	}
	return result;
}

export function approvalGlobDirectory(name: string, value: string | undefined, paths: typeof path.posix): string {
	if (!value || !isFullyQualifiedPath(value, paths)) throw new ConfigError(`Approval glob $${name} requires an absolute directory.`);
	return paths.resolve(value);
}

// 在目录内按 / 分隔的相对位置匹配后缀。目录本身对应 /。
function withinDirectory(directory: string, value: string, paths: typeof path.posix): string | undefined {
	if (!isFullyQualifiedPath(value, paths)) return;
	const relative = paths.relative(directory, value);
	if (relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative)) return `/${relative.split(paths.sep).join("/")}`;
}

function matchPathGlob({ directory, pattern, flavor }: PathGlob): (value: string) => boolean {
	const matches = picomatch(pattern, { ...globOptions, windows: flavor === "win32" });
	if (directory === undefined) return matches;
	return value => {
		const relative = withinDirectory(directory, value, path[flavor]);
		return relative !== undefined && matches(relative);
	};
}

export function matchesGuidValue(prefix: string, value: string): boolean {
	return value.startsWith(prefix) && /^[0-9a-f]{32}$/iu.test(value.slice(prefix.length));
}

/** 最后 32 个十六进制字符未知。只排除确定不相交的模式，不用展示模板匹配规则。 */
function mayMatchGuidGlob({ directory, pattern, flavor }: PathGlob, prefix: string): boolean {
	const paths = path[flavor];
	if (directory !== undefined) {
		if (!isFullyQualifiedPath(prefix, paths)) return false;
		const parent = withinDirectory(directory, paths.dirname(prefix), paths);
		if (parent === undefined) return matchesGuidValue(fold(paths.resolve(prefix), paths), fold(directory, paths)) && picomatch(pattern, globOptions)("/");
		prefix = `${parent === "/" ? "" : parent}/${paths.basename(prefix)}`;
	}
	if (!/^[\w ./:*?-]+$/u.test(pattern)) return true;
	prefix = fold(prefix, paths);
	pattern = pattern.replace(/^(?:\.\/)+/u, "");
	const literals = fold(pattern, paths).split(/[*?]/u);
	const first = literals[0] ?? "", last = path.posix.basename(literals.at(-1) ?? "");
	if (literals.length === 1) return matchesGuidValue(prefix, first);
	return (first.startsWith(prefix) || prefix.startsWith(first)) && /^[0-9a-f]*$/iu.test(last.slice(-32)) && prefix.endsWith(last.slice(0, -32));
}

/** 从文件名向上比较已知路径段。跨目录通配或复杂模式无法排除时保留可能命中。 */
function matchPathSuffix(suffix: string, { directory, pattern, flavor }: PathGlob): Match {
	const windows = flavor === "win32";
	if (directory && pattern === "/") {
		const candidate = windows ? directory.replaceAll("\\", "/").toLowerCase() : directory;
		return candidate.endsWith(`/${windows ? suffix.toLowerCase() : suffix}`) ? "possible" : "none";
	}
	// 后缀不包含卷根。盘符或字面 UNC 根只能约束未知的前缀。
	if (windows && !directory) pattern = pattern.replace(/^(?:[a-z]:|\/\/[\w.-]+\/[\w.$-]+)(?=\/)/iu, "");
	if (!/^[\p{L}\p{M}\p{N}_. /*?-]+$/u.test(pattern) || pattern.endsWith("/")) return "possible";
	const known = suffix.split("/"), parts = pattern.split("/");
	for (let i = parts.length - 1; i >= 0; i--) {
		const part = parts[i];
		if (part === "**") return directory === undefined && i === 0 ? "definite" : "possible";
		if (i === 0 && part === "" && directory === undefined && known.length) return "none";
		const name = known.pop();
		if (!part || part.includes("**") || name === undefined) break;
		if (!picomatch(part, globOptions)(name)) return "none";
	}
	return "possible";
}

function mayMatchWindowsPath({ directory, pattern }: PathGlob): boolean {
	if (directory !== undefined || pattern.startsWith("//") || /^[a-z]:\//iu.test(pattern)) return true;
	// 单根模式只检查 Bash 路径。未锚定的 glob 也可能匹配挂载点背后的宿主目录。
	return !pattern.startsWith("/") && !pattern.startsWith("skill://") && picomatch.scan(pattern).isGlob;
}

export function matchShellPath(target: ShellUnit["target"], patterns: PathGlob[]): Match {
	if (target.kind === "path-suffix") {
		let result: Match = "none";
		for (const glob of patterns) {
			const match = matchPathSuffix(target.value, glob);
			if (match === "definite") return match;
			if (match === "possible") result = match;
		}
		return result;
	}
	if (target.kind !== "path") return "none";
	const { value, shape } = target;
	if (shape === undefined || shape === "unmapped") {
		if (matchesExactPath(value, patterns)) return "definite";
		return shape === "unmapped" && patterns.some(mayMatchWindowsPath) ? "possible" : "none";
	}
	return matchesShape(shape, patterns) ? "definite" : "none";
}

type PathShape = GeneratedFile | { guidPrefix: string };
export type CommandPath = string | PathShape;

function matchesShape(shape: PathShape, patterns: PathGlob[]) {
	return "guidPrefix" in shape ? patterns.some(glob => mayMatchGuidGlob(glob, shape.guidPrefix))
		: patterns.some(glob => matchesGeneratedFile(shape, glob));
}

export function matchCommandPaths(patterns: PathGlob[]) {
	const globs = patterns.map(matchPathGlob);
	return (file: CommandPath) => typeof file === "string" ? globs.some(matches => matches(file)) : matchesShape(file, patterns);
}

export function matchesExactPath(value: string, patterns: PathGlob[]): boolean {
	return patterns.some(glob => matchPathGlob(glob)(glob.directory === undefined && glob.flavor === "win32" ? value.replaceAll("\\", "/") : value));
}

export function matchesGeneratedFileValue(file: GeneratedFile, value: string, windows: boolean): boolean {
	const paths = windows ? path.win32 : path.posix;
	if (!isFullyQualifiedPath(value, paths) || paths.relative(file.directory, paths.dirname(value)) !== "") return false;
	return matchesGeneratedName(file.name, paths.basename(value), paths);
}

function matchesGeneratedName(shape: GeneratedFile["name"], name: string, paths: typeof path.posix): boolean {
	if (shape === "temporary") return /^[^.]+\.tmp$/u.test(fold(name, paths));
	return !shape || matchesNumericName(name, shape, paths);
}

function matchesGeneratedFile({ directory: parent, name }: GeneratedFile, { directory, pattern, flavor }: PathGlob): boolean {
	const paths = path[flavor];
	const child = (dir: string) => name === "temporary" ? mayMatchTemporaryFile(pattern, dir, paths) : mayMatchChild(pattern, dir, name, paths);
	if (directory === undefined) return child(parent);
	const relative = withinDirectory(directory, parent, paths);
	if (relative !== undefined) return pattern !== "/" && child(relative);
	// 文件名未知，但父目录已知。在变量目录外，唯一可能命中的子项是变量目录本身。
	return paths.relative(directory, parent) === ".." && picomatch(pattern, globOptions)("/")
		&& matchesGeneratedName(name, paths.basename(directory), paths);
}

const fold = (value: string, paths: typeof path.posix) => paths.sep === "\\" ? value.toLowerCase() : value;

// GetTempFileName 的随机主名不含点。只用必需的字面片段排除模式，不用展示名代替文件名。
function mayMatchTemporaryFile(pattern: string, directory: string, paths: typeof path.posix): boolean {
	const suffix = ".tmp";
	const options = { ...globOptions, windows: paths.sep === "\\" };
	if (options.windows) pattern = pattern.replaceAll("\\", "/");
	while (pattern.endsWith("/**")) {
		if (picomatch(pattern, options)(directory)) return true;
		pattern = pattern.slice(0, -3);
	}
	if (pattern === "**") return true;
	const slash = pattern.lastIndexOf("/"), name = pattern.slice(slash + 1);
	const parent = pattern.slice(0, slash) || "/";
	if (!/^[\p{L}\p{M}\p{N}\w. :/*?-]+$/u.test(parent)) return true;
	if (slash < 0 || !picomatch(parent, options)(directory)) return false;
	if (/^[\p{L}\p{M}\p{N}\w. -]+$/u.test(name)) return matchesGeneratedName("temporary", name, paths);
	// extglob 之前的普通前缀是必需的，如 *.env.!(example|sample) 至少包含 .env.。
	const head = name.split(/[!@+*?]\(/u, 1)[0] ?? "";
	if (!/^[\p{L}\p{M}\p{N}\w. *?-]*$/u.test(head)) return true;
	for (const part of fold(head, paths).split(/[*?]/u)) {
		const dot = part.indexOf(".");
		if (dot >= 0 && !suffix.startsWith(part.slice(dot))) return false;
	}
	if (head !== name) return true;
	const tail = fold(name.split(/[*?]/u).at(-1) ?? "", paths);
	return tail.endsWith(suffix) || /[*?]/u.test(name) && suffix.endsWith(tail);
}

function matchesNumericName(name: string, numeric: NumericFileName, paths: typeof path.posix): boolean {
	const value = fold(name, paths), prefix = fold(numeric.prefix, paths), suffix = fold(numeric.suffix, paths);
	return value.startsWith(prefix) && value.endsWith(suffix) && value.length >= prefix.length + suffix.length
		&& /^\d*$/u.test(value.slice(prefix.length, value.length - suffix.length));
}

function mayMatchNumericName(pattern: string, numeric: NumericFileName, paths: typeof path.posix): boolean {
	const first = pattern.search(/[*?]/u);
	if (first < 0) return matchesNumericName(pattern, numeric, paths);
	const prefix = fold(numeric.prefix, paths), suffix = fold(numeric.suffix, paths);
	const start = fold(pattern.slice(0, first), paths);
	const end = fold(pattern.slice(Math.max(pattern.lastIndexOf("*"), pattern.lastIndexOf("?")) + 1), paths);
	return (start.startsWith(prefix) || prefix.startsWith(start)) && (end.endsWith(suffix) || suffix.endsWith(end));
}

function mayMatchChild(glob: string, directory: string, numericName: NumericFileName | undefined, paths: typeof path.posix): boolean {
	if (numericName !== undefined && /^[\p{L}\p{M}\p{N}_ ./:*?-]+$/u.test(glob)) {
		if (!/[*?]/u.test(glob) && fold(paths.dirname(glob), paths) !== fold(directory, paths)) return false;
		if (!mayMatchNumericName(path.posix.basename(glob), numericName, paths)) return false;
	}
	// 只在能证明父目录不相交时排除规则。复杂模式不拿展示用的文件名去匹配。
	if (!/^\/[\w./*?-]+$/u.test(glob)) return true;
	const parent = glob.slice(0, glob.lastIndexOf("/")) || "/";
	if (!glob.includes("**")) return picomatch(parent, globOptions)(directory);
	const prefix = glob.split(/[*?]/u, 1)[0] ?? "";
	const root = prefix.slice(0, prefix.lastIndexOf("/"));
	return directory === root || directory.startsWith(`${root}/`) || path.posix.dirname(root) === directory;
}
