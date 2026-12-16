export interface MatchedIgnoreRule {
	readonly source: string;
	readonly directoryOnly: boolean;
	readonly negated: boolean;
}

export interface VisibilityRuleFile {
	readonly sourceType: "gitignore" | "piignore";
	readonly sourcePath: string;
	readonly absolutePath: string;
	readonly baseDirectory: string;
}

export interface CompiledVisibilityRuleSet {
	readonly sourceType: "builtin" | "gitignore" | "piignore";
	readonly baseDirectory: string;
	readonly hasNegatedRule: boolean;
	match(relative: string, directory: boolean, previous: MatchedIgnoreRule | undefined): MatchedIgnoreRule | undefined;
}
