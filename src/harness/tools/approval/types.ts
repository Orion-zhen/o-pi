import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { EditParams } from "../files/edit/types.ts";
import type { WriteParams } from "../files/write/types.ts";
import type { ShellName } from "../shell/runtime/platform.ts";
import type { NetworkScope } from "../web/network/network-policy.ts";

export interface NumericFileName {
	prefix: string;
	suffix: string;
}

type CommandTarget = { kind: "command"; value: string };
export type GeneratedFile = { directory: string; name?: NumericFileName | "temporary" };
export interface ShellPathTarget {
	kind: "path";
	value: string;
	/** 未映射的 Bash 路径仍可按原路径匹配。生成路径的 value 仅用于展示。 */
	shape?: "unmapped" | GeneratedFile | { guidPrefix: string };
}

/** 未知参数保留源词，不作为字面值。 */
export type ShellArg = string | { source: string; singleField?: true; unresolved?: true; sensitive?: true; generatedFile?: GeneratedFile; guidPrefix?: string; elements?: readonly string[] };
export type ShellArgv = readonly [program: string, ...args: ShellArg[]];

export interface ShellPipeline {
	unit: ShellUnit;
	/** 每个阶段可有多组静态展开结果。 */
	stages: ShellArgv[][];
}

type CommandContext = { commands: ShellArgv[]; directories: string[] };

export type ShellUnit = (
	| { action: "execute"; target: CommandTarget; commands?: never }
	| ({ action: "execute"; target: CommandTarget } & CommandContext)
	| { action: "write_redirect"; target: CommandTarget | ShellPathTarget | { kind: "path-suffix"; value: string }; commands?: never }
	| ({ action: "write_file"; target: ShellPathTarget } & CommandContext)
	| { action: "create_directory"; target: ShellPathTarget; commands?: never }
) & {
	analysisFact?: "shell.run-opaque-input" | "system.disrupt-host";
	analysisNote?: string;
	/** 顶层源表达式。嵌套脚本可能已展开敏感值，不作为脱敏展示来源。 */
	source?: string;
	/** 已证明脚本无法执行或副作用仅限临时目录，无需交互确认。 */
	effect_scope?: "none" | "temporary";
	remember: boolean;
};

export interface WebFetchTarget {
	scope: NetworkScope;
	url: string;
	redacted: boolean;
	origin: string;
	addresses: readonly string[];
}

export type ShellApprovalRequest = ({ tool: "bash" } | { tool: "powershell"; homeDirectory: string }) & {
	cwd: string;
	units: ShellUnit[];
	pipelines: ShellPipeline[];
	allowSessionMemory: boolean;
	askpassCommand?: string;
	detail: { command: string; environment?: Readonly<Record<string, string | null>> };
}

type FileUnit<Action extends "write_file" | "edit_file"> = {
	action: Action;
	/** 同一技能 URI 可绑定不同目录，会话许可随挂载隔离。 */
	target: { kind: "path"; value: string; mountKey?: string };
	effect_scope?: "temporary";
	remember: true;
};

export type FileApprovalRequest = { cwd: string } & (
	| { tool: "write"; detail: WriteParams; unit: FileUnit<"write_file"> }
	| { tool: "edit"; detail: EditParams; unit: FileUnit<"edit_file"> }
);

export interface WebFetchApprovalRequest {
	tool: "webfetch";
	cwd: string;
	detail: WebFetchTarget;
	unit: { action: "fetch_url"; target: { kind: "url"; value: string }; remember: true; effect_scope?: never };
}

export type SingleTargetRequest = FileApprovalRequest | WebFetchApprovalRequest;
export type ApprovalUnit = ShellUnit | SingleTargetRequest["unit"];
export type ApprovalRequest = ShellApprovalRequest | SingleTargetRequest;

export interface ApprovalAskItem {
	unit: ApprovalUnit;
	reason: string;
}

export interface AskDecision {
	kind: "ask";
	items: readonly [ApprovalAskItem, ...ApprovalAskItem[]];
}

export type ApprovalDecision =
	| { kind: "allow" }
	| AskDecision
	| { kind: "deny"; reason: string; rule_name?: string };

type ApprovalDefaultAction = "allow" | "ask" | "deny";

export type ShellCommandPrefix = readonly [program: string, ...args: string[]];

/** directory 是配置加载时解析的字面目录，不参与 glob 匹配。 */
export interface PathGlob {
	flavor: "win32" | "posix";
	pattern: string;
	directory?: string;
}

export type ShellScope = { shell?: ShellName };

export type CommandRule<G = PathGlob> = { command: ShellCommandPrefix; except?: ShellCommandPrefix[] } & (
	| { exact: true; arg_globs?: never; path_globs?: never }
	| { exact?: false; arg_globs?: string[]; path_globs?: never }
	| { exact?: false; arg_globs?: never; path_globs: G[] }
);

export type ShellPolicyCommandMatcher = ShellScope & { classifier: string } & (CommandRule | { pipeline: CommandRule[] });

type RuleAction = { action: "ask" | "deny"; reason: string };

export type FileFact<G = PathGlob> = RuleAction & ({ path_globs: G[] } | { match_all: true });
export type NetworkFact = RuleAction & ({ network_scope: WebFetchTarget["scope"] } | { match_all: true });

export type ShellFactSettings<G = PathGlob> = (RuleAction | { action?: never; reason?: string }) & ShellScope & {
	path_globs?: G[];
	match_all?: true;
};

export type ShellPolicyFact = ShellFactSettings & { commands: ShellPolicyCommandMatcher[] };
export type ShellPolicyCombination = RuleAction & ShellScope & { all: string[] };

export interface ToolPolicy<F> {
	default_action: ApprovalDefaultAction;
	facts: Record<string, F>;
}

export interface ShellPolicyConfig extends ToolPolicy<ShellPolicyFact> {
	windows: boolean;
	combinations: Record<string, ShellPolicyCombination>;
}

export interface ApprovalGateConfig {
	enabled: boolean;
	ai_review: {
		enabled: boolean;
		model: string | null;
		thinking_level: ModelThinkingLevel;
		auto_apply_seconds: number;
		max_turns: number;
		max_tool_calls: number;
	};
	ui: {
		timeout_seconds: number;
	};
	tools: {
		shell: ShellPolicyConfig;
		write: ToolPolicy<FileFact>;
		edit: ToolPolicy<FileFact>;
		webfetch: ToolPolicy<NetworkFact>;
	};
}
