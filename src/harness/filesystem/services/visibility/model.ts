import type { ExistingPathKind } from "../../contracts/path.ts";
import type { VisibilityIntent } from "../../contracts/visibility.ts";
import type { PathIdentity } from "../../kernel/access-policy.ts";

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

export interface VisibilityEvaluateInput extends PathIdentity {
	readonly kind: ExistingPathKind;
	readonly intent: VisibilityIntent;
}
