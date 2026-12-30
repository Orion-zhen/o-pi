import picomatch from "picomatch";
import { matchCommandPaths, matchesGeneratedFileValue, matchesGuidValue } from "./path-match.ts";
import { isSingleField, nestedCommandStarts, subcommandOptions, type CommandView } from "./command-syntax.ts";
import type { CommandRule, ShellArg } from "../types.ts";

const isOption = (word: string) => /^(?:-[A-Za-z]|--[\w-]+)$/u.test(word);
const isLongOption = (word: string) => /^--[\w-]+$/u.test(word);

function alternatives(word: string): string[] {
	return /^\{[^,{}]+(?:,[^,{}]+)+\}$/u.test(word) ? word.slice(1, -1).split(",") : [word];
}

function compilePrefix({ command: [program, ...words], exact, arg_globs, path_globs }: CommandRule, nocase: boolean, windows: boolean, exception = false) {
	const sc = windows && alternatives(program).every((name) => /^sc(?:\.exe)?$/iu.test(name));
	const matchesProgram = picomatch(program, { dot: true, nonegate: true, nocase: nocase || sc });
	const glob = arg_globs && picomatch(arg_globs, { dot: true, nonegate: true });
	const groups = words.map(alternatives);
	const [head, ...tail] = groups;
	const first = sc ? head?.map((word) => word.toLowerCase()) : head;
	const optionRule = !glob && !words.includes("*") && first?.every(isOption);
	const flags = !exact && !glob && tail.length === 1 && tail[0]?.every(isOption) ? tail[0] : undefined;
	const searchLong = !exception && first?.every((word) => !word.startsWith("-")) && flags?.every(isLongOption);

	function matchesArgs(view: CommandView, start: number, possible = false): boolean {
		const { argv, options } = view;
		function matchesWord(group: string[], arg: ShellArg | undefined): boolean {
			if (group.length === 1 && group[0] === "*") return exception ? isSingleField(arg) : arg !== undefined;
			if (typeof arg === "string") return group.includes(arg);
			if (exception || !arg) return false;
			if (possible && arg.unresolved) return true;
			const file = arg.generatedFile;
			if (file && group.some(word => matchesGeneratedFileValue(file, word, windows))) return true;
			const prefix = arg.guidPrefix;
			return prefix !== undefined && group.some(word => matchesGuidValue(prefix, word)) || arg.elements?.some(value => group.includes(value)) === true;
		}
		function unknownOption(from: number): boolean {
			if (!possible) return false;
			for (let i = from; i < argv.length; i++) {
				const arg = argv[i];
				if (arg === "--") break;
				if (typeof arg === "object" && arg.unresolved) return true;
			}
			return false;
		}
		function matchesTail(pos: number): boolean {
			const end = pos + tail.length;
			if (exact && end !== argv.length || !tail.every((group, i) => matchesWord(group, argv[pos + i]))) return false;
			return matchesOperands(argv.slice(end));
		}
		function matchesOperands(args: readonly ShellArg[]): boolean {
			if (!glob) return true;
			return args.some(arg => {
				if (typeof arg === "string") return glob(arg);
				if (possible && arg.unresolved) return true;
				return arg.elements?.some(value => glob(value)) || glob(arg.source.replace(/^["']|["']$/gu, ""));
			});
		}
		// cmd 开关可以位于目标前后。
		if (path_globs && argv[0].startsWith("cmd:") && groups.length && groups.every(group => group.every(w => /^\/[a-z]+$/iu.test(w)))) {
			return groups.every(group => group.some(w => argv.includes(w.toLowerCase(), 1)));
		}
		if (!first) return exact && view.packageManager ? start === argv.length : matchesTail(1);

		if (!exception && !exact && !tail.length) {
			if (!glob && first.length === 1 && first[0] === "-" && view.input) return view.input.kind === "stdin";
			if (view.transfer && first.every(word => /^--?[a-z]/iu.test(word))) {
				return view.transfer.options.some(({ name, value }) => first.some(word => name === (word.length === 2 ? word : word.toLowerCase()))
					&& (!glob || value !== undefined && matchesOperands([value])));
			}
		}
		if (!exception && !exact && options) {
			if (options.kind === "clustered" && options.flags.some((t) => first.includes(t.rawName) && matchesTail(t.index + 2))) return true;
			if (optionRule && options.kind === "unordered") return groups.every((group) => group.every(isOption)
				? unknownOption(1) || group.some((name) => options.names.includes(name)) : possible || group.some((word) => argv.includes(word, 1)));
		}
		const at = (pos: number) => {
			const arg = argv[pos];
			if (!matchesWord(first, sc && typeof arg === "string" ? arg.toLowerCase() : arg)) return false;
			const next = pos + 1;
			if (flags) {
				const options = subcommandOptions(argv, next);
				if (options && (options.shortFlags || searchLong)) return (!exception || options.definite) && (unknownOption(next) || options.names.some((name) => flags.includes(name)));
			}
			if (matchesTail(next)) return true;
			return !exception && tail.length > 0 && nestedCommandStarts(view, next).some(matchesTail);
		};
		if (at(start)) return true;
		if (start === 1 || view.service && !first.some((word) => word.startsWith("-"))) return false;
		return at(1);
	}
	return { matchesProgram, matchesArgs };
}

export type Match = "definite" | "possible" | "none";

export function matchCommand(rule: CommandRule, nocase: boolean, windows: boolean): (views: CommandView[]) => Match {
	const main = compilePrefix(rule, nocase, windows);
	const matchesPath = rule.path_globs && matchCommandPaths(rule.path_globs);
	const anyProgram = rule.command[0] === "*";
	const exclusions = rule.except?.map(command => compilePrefix({ command }, nocase, windows, true)) ?? [];
	return views => {
		let result: Match = "none";
		for (const view of views) {
			const program = view.argv[0];
			if (!main.matchesProgram(program)) continue;
			const paths = anyProgram ? view.allPaths : view.paths;
			const pathMiss = matchesPath && !paths.some(matchesPath);
			if (pathMiss && (anyProgram || !view.unknownPath)) continue;
			for (const start of view.starts) {
				if (exclusions.some(prefix => prefix.matchesProgram(program) && prefix.matchesArgs(view, start))) continue;
				if (!pathMiss && main.matchesArgs(view, start)) return "definite";
				if (result === "none" && view.hasUnresolved && main.matchesArgs(view, start, true)) result = "possible";
			}
		}
		return result;
	};
}
