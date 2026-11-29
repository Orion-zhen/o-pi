import type { SyntaxNode } from "./types.ts";

const DYNAMIC_NODE_TYPES = new Set([
	"arithmetic_expansion",
	"brace_expansion",
	"command_substitution",
	"expansion",
	"extglob_pattern",
	"process_substitution",
	"simple_expansion",
]);

export function containsDynamicShellNode(root: SyntaxNode): boolean {
	const stack = [root];
	for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
		if (DYNAMIC_NODE_TYPES.has(node.type)) return true;
		stack.push(...node.namedChildren);
	}
	return false;
}

interface ShellWordOptions {
	ansiQuotes?: boolean;
	allowGlob?: boolean;
	resolveHome?: () => string | undefined;
	resolveExpansion?: (source: string, start: number, prefix: string, quoted: boolean) => { value: string; end: number } | undefined;
}

/** 解码单个 Shell word。引号与转义共用一套规则，动态展开由调用方提供。 */
export function expandShellWord(source: string, options: ShellWordOptions): { value: string; glob: boolean; expansions: number } | undefined {
	let result = "", glob = false, expansions = 0;
	let quote: "'" | "\"" | undefined;
	for (let index = 0; index < source.length; index += 1) {
		const character = source.charAt(index);
		if (quote === "'") {
			if (character === "'") quote = undefined;
			else result += character;
			continue;
		}
		if (character === "\"") {
			quote = quote === "\"" ? undefined : "\"";
			continue;
		}
		if (character === "'" && quote === undefined) {
			quote = "'";
			continue;
		}
		if (character === "\\") {
			const next = source[index + 1];
			if (next === undefined) return undefined;
			index += 1;
			if (next === "\n") continue;
			if (quote === "\"" && next !== "$" && next !== "`" && next !== "\"" && next !== "\\") result += "\\";
			result += next;
			continue;
		}
		if (character === "$") {
			expansions++;
			if (options.ansiQuotes && quote === undefined && source[index + 1] === "'") {
				const ansi = /^\$'((?:[^'\\]|\\[abefnrtv\\'"])*)'/u.exec(source.slice(index));
				if (!ansi || ansi[1] === undefined) return;
				const escapes: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
				result += ansi[1].replace(/\\(.)/gu, (_, code: string) => escapes[code] ?? code);
				index += ansi[0].length - 1;
				continue;
			}
			const expansion = options.resolveExpansion?.(source, index, result, quote !== undefined);
			if (!expansion) return undefined;
			result += expansion.value;
			index = expansion.end;
			continue;
		}
		if (character === "`") return undefined;
		if (quote === undefined && (character === "*" || character === "?" || character === "[")) {
			if (!options.allowGlob) return undefined;
			glob = true;
		}
		if (quote === undefined && character === "{") {
			const group = /^\{[\w./-]*\}/u.exec(source.slice(index))?.[0];
			if (!group || group.includes("..")) return;
			result += group; index += group.length - 1; continue;
		}
		if (quote === undefined && character === "~" && index === 0) {
			if (source.length !== 1 && source[1] !== "/") return undefined;
			const home = options.resolveHome?.();
			if (home === undefined) return undefined;
			result += home;
			continue;
		}
		result += character;
	}
	return quote === undefined ? { value: result, glob, expansions } : undefined;
}

export function decodeShellWord(source: string): string | undefined {
	return expandShellWord(source, {})?.value;
}
