import ignore from "ignore";

import type { FsOperationContext } from "../../contracts/result.ts";
import type { IgnoreConfig } from "../../contracts/visibility.ts";
import type { NativeFileSystem } from "../../contracts/native.ts";
import { skipNativeIoError } from "../../kernel/native-error.ts";
import type { CompiledVisibilityRuleSet, MatchedIgnoreRule, VisibilityRuleFile } from "./model.ts";

const BUILTIN_RULES: Readonly<Record<IgnoreConfig["builtinProfile"], readonly string[]>> = {
	none: [],
	minimal: ["node_modules/", ".DS_Store"],
	performance: ["node_modules/", "target/", ".venv/", "__pycache__/", ".pytest_cache/", ".gradle/", ".next/cache/"],
};

export function compileBaseVisibilityRules(config: IgnoreConfig, caseInsensitive: boolean): CompiledVisibilityRuleSet[] {
	const rules = BUILTIN_RULES[config.builtinProfile];
	return rules.length ? [compileRules(rules, "builtin", ".", "builtin", caseInsensitive)] : [];
}

export async function compileVisibilityRuleFiles(
	native: NativeFileSystem, files: readonly VisibilityRuleFile[], caseInsensitive: boolean, context: FsOperationContext,
): Promise<CompiledVisibilityRuleSet[]> {
	const sets: CompiledVisibilityRuleSet[] = [];
	for (const file of files) {
		const bytes = await native.read(file.absolutePath, context).catch(skipNativeIoError);
		if (bytes === undefined) continue;
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch (error) {
			if (!(error instanceof TypeError)) throw error;
			continue;
		}
		const patterns = text.replace(/^\uFEFF/u, "").split(/\r?\n/u).map(line => line.replace(/\r$/u, ""))
			.filter(line => line.trim() !== "" && !line.startsWith("#"));
		if (patterns.length) sets.push(compileRules(patterns, file.sourceType, file.baseDirectory, file.sourcePath, caseInsensitive));
	}
	return sets;
}

export function resolveCaseInsensitive(gitIgnoreCase: boolean | undefined, platform: NodeJS.Platform): boolean {
	return gitIgnoreCase ?? (platform === "win32" || platform === "darwin");
}

function compileRules(
	patterns: readonly string[], sourceType: CompiledVisibilityRuleSet["sourceType"],
	baseDirectory: string, source: string, caseInsensitive: boolean,
): CompiledVisibilityRuleSet {
	const options = { ignorecase: caseInsensitive };
	const matcher = ignore(options).add(patterns);
	// 整组判定是否匹配，再按顺序区分父目录排除和文件否定规则。
	const rules = patterns.map(pattern => {
		const negated = pattern.startsWith("!");
		return { rule: { source, directoryOnly: pattern.trimEnd().endsWith("/"), negated }, matcher: ignore(options).add(negated ? pattern.slice(1) : pattern) };
	});
	return {
		sourceType, baseDirectory, hasNegatedRule: rules.some(({ rule }) => rule.negated),
		match(relative, directory, previous) {
			const target = directory ? `${relative}/` : relative;
			const { ignored, unignored } = matcher.test(target);
			if (!ignored && !unignored) return previous;
			const belowDirectory = !directory || relative.includes("/");
			let winner: MatchedIgnoreRule | undefined = previous;
			let parentExcluded = belowDirectory && previous !== undefined && !previous.negated && previous.directoryOnly;
			for (const { matcher, rule } of rules) {
				if (!matcher.ignores(target) || (rule.negated && parentExcluded)) continue;
				winner = rule;
				if (!rule.negated && belowDirectory && rule.directoryOnly) parentExcluded = true;
			}
			return winner;
		},
	};
}
