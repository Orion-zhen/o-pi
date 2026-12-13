import type path from "node:path";
import type { ExistingRef } from "../../contracts/path.ts";
import type { VisibilityAnnotation, VisibilityPolicy } from "../../contracts/visibility.ts";
import { CompiledPathRuleMatcher } from "../../kernel/access-policy.ts";
import type { CompiledVisibilityRuleSet, MatchedIgnoreRule } from "./model.ts";

/** 只评估已加载的规则。调用方按目录增量加载规则文件。 */
export class VisibilityEvaluator {
	private readonly sources: Record<CompiledVisibilityRuleSet["sourceType"], Map<string, CompiledVisibilityRuleSet>> = {
		builtin: new Map(), gitignore: new Map(), piignore: new Map(),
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
			this.sources[set.sourceType].set(set.baseDirectory, set);
			if (set.hasNegatedRule) this.negatedBases.add(set.baseDirectory);
		}
	}

	evaluate(ref: ExistingRef, absolutePath: string): VisibilityAnnotation {
		const directory = ref.kind === "directory";
		if (this.configured.match({ ...ref, absolutePath }) !== undefined) return { ignored: true, prune: directory, source: "file-tools.jsonc" };
		const pathname = ref.workspacePath;
		if (pathname === undefined || pathname === ".") return { ignored: false };
		// 每个目录每种来源至多一份规则，按祖先顺序匹配即可。
		const ancestors = ["."];
		for (let slash = pathname.indexOf("/"); slash >= 0; slash = pathname.indexOf("/", slash + 1)) {
			ancestors.push(pathname.slice(0, slash));
		}
		const tracked = this.tracked.has(this.caseInsensitive ? pathname.toLowerCase() : pathname);
		for (const source of ["piignore", "gitignore", "builtin"] as const) {
			let winner: MatchedIgnoreRule | undefined;
			const rules = this.sources[source];
			if (!rules.size) continue;
			for (const base of ancestors) {
				const set = rules.get(base);
				if (!set) continue;
				winner = set.match(base === "." ? pathname : pathname.slice(base.length + 1), directory, winner);
			}
			if (!winner || (tracked && source === "gitignore" && !winner.negated)) continue;
			if (winner.negated) return { ignored: false };
			const prune = directory && !this.negatedBases.has(pathname) && !ancestors.some(base => this.negatedBases.has(base));
			return { ignored: true, prune, source: winner.source };
		}
		return { ignored: false };
	}
}
