import os from "node:os";
import path from "node:path";
import picomatch from "picomatch";
import { ConfigError } from "../../config/loader.ts";
import { isFullyQualifiedPath } from "../../filesystem/kernel/access-policy.ts";
import type { ApprovalUnit, NumericFileName, PathGlob } from "../types.ts";
import type { Match } from "./command-match.ts";

const globOptions = { dot: true, nonegate: true };

interface RemoteGlobVariables {
	paths: typeof path;
	homeDirectory: string;
	bindings: Array<[name: string, glob: PathGlob]>;
}

// 仅展开首个完整路径段。变量的值不再参与变量展开或 glob 解析。
export function resolvePathGlobs(patterns: string[], use: "path" | "argument", remote?: RemoteGlobVariables): PathGlob[] {
	const result: PathGlob[] = [];
	const paths = remote?.paths ?? path;
	const scope: Pick<PathGlob, "flavor"> = remote ? { flavor: paths.sep === "\\" ? "win32" : "posix" } : {};
	for (const pattern of patterns) {
		const head = /^(?:%[\w()]+%|\$\{(?:env:)?[A-Za-z_][\w()]*\}|\$(?:env:)?[A-Za-z_]\w*)(?=[/\\]|$)/iu.exec(pattern)?.[0];
		if (head === undefined) {
			result.push({ ...scope, pattern: use === "path" ? pattern.replaceAll("\\", "/") : pattern });
			continue;
		}
		const windows = head.startsWith("%");
		if (windows && paths.sep !== "\\") continue;
		const reference = windows ? head.slice(1, -1) : head.startsWith("${") ? head.slice(2, -1) : head.slice(1);
		const name = reference.replace(/^env:/iu, "");
		const glob: PathGlob = { ...scope, pattern: pattern.slice(head.length).replaceAll("\\", "/") || "/" };
		if (remote && name !== "HOME") remote.bindings.push([name, glob]);
		else {
			const value = remote?.homeDirectory ?? (!windows && reference === "HOME" ? os.homedir() : process.env[name]);
			glob.directory = approvalGlobDirectory(name, value, paths);
		}
		result.push(glob);
	}
	return result;
}

export function approvalGlobDirectory(name: string, value: string | undefined, paths: typeof path.posix): string {
	if (!value || !isFullyQualifiedPath(value, paths)) throw new ConfigError(`Approval glob $${name} requires an absolute directory.`);
	return paths.resolve(value);
}

// 在目录内按 / 分隔的相对位置匹配后缀。目录本身对应 /。
function withinDirectory(directory: string, value: string, paths = path): string | undefined {
	if (!isFullyQualifiedPath(value, paths)) return;
	const relative = paths.relative(directory, value);
	if (relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative)) return `/${relative.split(paths.sep).join("/")}`;
}

export function matchPathGlob({ directory, pattern, flavor }: PathGlob): (value: string) => boolean {
	const matches = picomatch(pattern, flavor ? { ...globOptions, windows: flavor === "win32" } : globOptions);
	if (directory === undefined) return matches;
	return value => {
		const relative = withinDirectory(directory, value, flavor ? path[flavor] : path);
		return relative !== undefined && matches(relative);
	};
}

export function matchesGuidValue(prefix: string, value: string): boolean {
	return value.startsWith(prefix) && /^[0-9a-f]{32}$/iu.test(value.slice(prefix.length));
}

/** 最后 32 个十六进制字符未知。只排除确定不相交的模式，不用展示模板匹配规则。 */
export function mayMatchGuidGlob({ directory, pattern, flavor }: PathGlob, prefix: string): boolean {
	const paths = flavor ? path[flavor] : path;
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
	const windows = (flavor ? path[flavor] : path).sep === "\\";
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

export function matchShellPath(target: ApprovalUnit["target"], patterns: PathGlob[]): Match {
	if (target.kind === "path-suffix") {
		let result: Match = "none";
		for (const glob of patterns) {
			const match = matchPathSuffix(target.value, glob);
			if (match === "definite") return match;
			if (match === "possible") result = match;
		}
		return result;
	}
	if (matchesTargetPath(target, patterns)) return "definite";
	return target.kind === "path" && target.unmapped && patterns.some(mayMatchWindowsPath) ? "possible" : "none";
}

export function matchesTargetPath(target: ApprovalUnit["target"], patterns: PathGlob[]): boolean {
	if (target.kind !== "path") return false;
	const { value, directory: parent, numericName, guidPrefix } = target;
	if (guidPrefix !== undefined) return patterns.some(glob => mayMatchGuidGlob(glob, guidPrefix));
	return patterns.some(glob => {
		const { directory, pattern } = glob;
		const paths = glob.flavor ? path[glob.flavor] : path;
		if (parent === undefined) return matchPathGlob(glob)(directory === undefined && glob.flavor !== "posix" ? value.replaceAll("\\", "/") : value);
		if (directory === undefined) return mayMatchChild(pattern, parent, numericName, paths);
		const relative = withinDirectory(directory, parent, paths);
		if (relative !== undefined) return pattern !== "/" && mayMatchChild(pattern, relative, numericName, paths);
		// 文件名未知，但父目录已知。在变量目录外，唯一可能命中的子项是变量目录本身。
		return paths.relative(directory, parent) === ".." && picomatch(pattern, globOptions)("/")
			&& (!numericName || matchesNumericName(paths.basename(directory), numericName, paths));
	});
}

const fold = (value: string, paths = path) => paths.sep === "\\" ? value.toLowerCase() : value;

function matchesNumericName(name: string, numeric: NumericFileName, paths = path): boolean {
	const value = fold(name, paths), prefix = fold(numeric.prefix, paths), suffix = fold(numeric.suffix, paths);
	return value.startsWith(prefix) && value.endsWith(suffix) && value.length >= prefix.length + suffix.length
		&& /^\d*$/u.test(value.slice(prefix.length, value.length - suffix.length));
}

function mayMatchNumericName(pattern: string, numeric: NumericFileName, paths = path): boolean {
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
