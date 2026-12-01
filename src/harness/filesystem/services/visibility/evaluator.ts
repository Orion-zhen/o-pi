import type path from "node:path";
import type { VisibilityAnnotation, VisibilityPolicy } from "../../contracts/visibility.ts";
import { CompiledPathRuleMatcher } from "../../kernel/access-policy.ts";
import type { CompiledVisibilityRuleSet, MatchedIgnoreRule, VisibilityEvaluateInput } from "./model.ts";

/** 只评估已加载的规则。调用方按目录增量加载规则文件。 */
export class VisibilityEvaluator {
	private readonly sources: Record<CompiledVisibilityRuleSet["sourceType"], CompiledVisibilityRuleSet[]> = {
		builtin: [], gitignore: [], piignore: [],
	};
	private readonly negatedBases = new Set<string>();
	private readonly tracked: ReadonlySet<string>;
	private readonly configured: CompiledPathRuleMatcher;

	constructor(
		rules: readonly CompiledVisibilityRuleSet[], tracked: ReadonlySet<string>, policy: VisibilityPolicy,
		private readonly caseInsensitive: boolean, homeDirectory: string, paths: typeof path.posix,
	) {
		this.addRules(rules);
		this.tracked = caseInsensitive ? new Set(Array.from(tracked, p => p.toLowerCase())) : tracked;
		this.configured = new CompiledPathRuleMatcher(policy.ignoredPaths, homeDirectory, paths);
	}

	addRules(rules: readonly CompiledVisibilityRuleSet[]): void {
		for (const set of rules) {
			const source = this.sources[set.sourceType];
			source.push(set);
			// 只需保证祖先排在后代之前。兄弟目录的规则不会同时匹配同一路径。
			source.sort((a, b) => baseLength(a) - baseLength(b));
			if (set.hasNegatedRule) this.negatedBases.add(set.baseDirectory);
		}
	}

	evaluate(input: VisibilityEvaluateInput): VisibilityAnnotation {
		const searchDirectory = input.intent === "search" && input.kind === "directory";
		if (this.configured.match(input) !== undefined) return { ignored: true, prune: searchDirectory, source: "file-tools.jsonc" };
		const pathname = input.workspacePath;
		if (pathname === undefined) return { ignored: false, prune: false };
		const tracked = this.tracked.has(this.caseInsensitive ? pathname.toLowerCase() : pathname);
		for (const source of ["piignore", "gitignore", "builtin"] as const) {
			let winner: MatchedIgnoreRule | undefined;
			for (const set of this.sources[source]) {
				if (!inside(pathname, set.baseDirectory) || pathname === set.baseDirectory) continue;
				const relative = set.baseDirectory === "." ? pathname : pathname.slice(set.baseDirectory.length + 1);
				winner = set.match(relative, input.kind === "directory", winner);
			}
			if (!winner || (tracked && source === "gitignore" && !winner.negated)) continue;
			const ignored = !winner.negated;
			return { ignored, prune: ignored && searchDirectory && !this.mayIncludeDescendant(pathname), source: winner.source };
		}
		return { ignored: false, prune: false };
	}

	private mayIncludeDescendant(pathname: string): boolean {
		for (const base of this.negatedBases) if (inside(`${pathname}/child`, base)) return true;
		return false;
	}
}

function baseLength(set: CompiledVisibilityRuleSet): number {
	return set.baseDirectory === "." ? 0 : set.baseDirectory.length;
}

function inside(path: string, base: string): boolean {
	return base === "." || path === base || path.startsWith(`${base}/`);
}
