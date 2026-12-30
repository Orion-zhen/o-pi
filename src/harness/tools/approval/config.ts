import {
	CONFIG_DEFINITIONS,
	ConfigError,
	configSchema,
	loadMergedConfig,
} from "../../config/loader.ts";
import { approvalGlobDirectory, resolvePathGlobs } from "./rules/path-match.ts";
import type { WorkspaceSite } from "../../workspace/site.ts";
import { compile, type Validator } from "@earendil-works/pi-schema";
import type {
	ApprovalGateConfig, CommandRule, FileFact, NetworkFact, PathGlob, ShellCommandPrefix, ShellFactSettings,
	ShellPolicyCombination, ShellPolicyCommandMatcher, ShellPolicyFact, ShellScope, ToolPolicy,
} from "./types.ts";

let validateComplete: Validator | undefined;

type ConfigStage = ShellCommandPrefix | ({ command: ShellCommandPrefix } & (
	| { arg_globs: string[]; path_globs?: never }
	| { path_globs: string[]; arg_globs?: never }
));
type ConfigMatcher = ShellScope & { platform?: "linux" | "darwin" | "win32" } & (CommandRule<string> | { pipeline: ConfigStage[] });
type ConfigShellFact = ShellFactSettings<string> & { commands?: Record<string, ConfigMatcher | false> };

type ShellPolicyFile = ToolPolicy<ConfigShellFact | false> & { combinations: Record<string, ShellPolicyCombination | false> };

interface ConfigFile extends Omit<ApprovalGateConfig, "tools"> {
	tools: {
		write: ToolPolicy<FileFact<string> | false>;
		edit: ToolPolicy<FileFact<string> | false>;
		webfetch: ToolPolicy<NetworkFact | false>;
		shell: ShellPolicyFile;
	};
}

type ApprovalEnvironment = Pick<WorkspaceSite, "platform" | "paths" | "homeDirectory" | "agentDirectory" | "readEnvironment">;

export async function loadApprovalGateConfig(environment: ApprovalEnvironment, signal?: AbortSignal): Promise<ApprovalGateConfig> {
	const merged = await loadMergedConfig(CONFIG_DEFINITIONS.approvalGate);

	const bindings: Array<[name: string, glob: PathGlob]> = [];
	const { homeDirectory, agentDirectory, paths } = environment;
	const variables = { homeDirectory, agentDirectory, paths, bindings };
	const config = compileConfig(merged, patterns => resolvePathGlobs(patterns, variables), environment.platform);
	if (bindings.length) {
		const names = new Set(bindings.map(([name]) => name));
		const env = await environment.readEnvironment([...names], signal);
		for (const [name, glob] of bindings) glob.directory = approvalGlobDirectory(name, env[name], paths);
	}
	return config;
}

type ResolveGlobs = (patterns: string[]) => PathGlob[];

function compileConfig(value: unknown, globs: ResolveGlobs, platform: NodeJS.Platform): ApprovalGateConfig {
	validateComplete ??= completeSchemaValidator();
	if (!validateComplete.check(value)) {
		throw new ConfigError("approval-gate merged config does not match schema.", { errors: validateComplete.errors(value) });
	}
	const file = value as ConfigFile;
	return {
		...file,
		tools: {
			write: compileTool(file.tools.write, fact => compileFileFact(fact, globs)),
			edit: compileTool(file.tools.edit, fact => compileFileFact(fact, globs)),
			webfetch: compileTool(file.tools.webfetch, fact => fact),
			shell: compileShellPolicy(file.tools.shell, globs, platform),
		},
	};
}

function compileFileFact(fact: FileFact<string>, globs: ResolveGlobs): FileFact {
	return "path_globs" in fact ? { ...fact, path_globs: globs(fact.path_globs) } : fact;
}

function compileTool<F extends object, R>(file: ToolPolicy<F | false>, compileFact: (fact: F) => R): ToolPolicy<R> {
	const facts: Record<string, R> = {};
	for (const [id, fact] of Object.entries(file.facts)) {
		if (fact !== false) facts[id] = compileFact(fact);
	}
	return { default_action: file.default_action, facts };
}

function compileCommand(rule: CommandRule<string>, globs: ResolveGlobs): CommandRule {
	const { path_globs, ...prefix } = rule;
	return path_globs ? { ...rule, path_globs: globs(path_globs) } : prefix;
}

function compileMatcher(classifier: string, { shell, platform, ...rule }: ConfigMatcher, globs: ResolveGlobs, target: NodeJS.Platform): ShellPolicyCommandMatcher | undefined {
	if (platform !== undefined && platform !== target) return;
	const scope = shell ? { classifier, shell } : { classifier };
	if ("pipeline" in rule) {
		const pipeline = rule.pipeline.map(stage => "command" in stage ? compileCommand(stage, globs) : { command: stage });
		return { ...scope, pipeline };
	}
	return { ...scope, ...compileCommand(rule, globs) };
}

function compileShellPolicy(file: ShellPolicyFile, globs: ResolveGlobs, platform: NodeJS.Platform): ApprovalGateConfig["tools"]["shell"] {
	const facts: Record<string, ShellPolicyFact> = {};
	for (const [factId, fact] of Object.entries(file.facts)) {
		if (fact === false) continue;
		const { commands: rules = {}, path_globs, ...settings } = fact;
		const commands: ShellPolicyCommandMatcher[] = [];
		for (const [classifier, rule] of Object.entries(rules)) {
			if (rule === false) continue;
			const matcher = compileMatcher(classifier, rule, globs, platform);
			if (matcher) commands.push(matcher);
		}
		facts[factId] = { ...settings, commands, ...(path_globs && { path_globs: globs(path_globs) }) };
	}
	const combinations: Record<string, ShellPolicyCombination> = {};
	for (const [name, combination] of Object.entries(file.combinations)) {
		if (combination === false) continue;
		for (const factId of combination.all) {
			if (!Object.hasOwn(file.facts, factId)) {
				throw new ConfigError("approval shell policy combination references an unknown fact.", { combination: name, fact: factId });
			}
		}
		if (combination.all.every((id) => Object.hasOwn(facts, id))) combinations[name] = combination;
	}
	return { default_action: file.default_action, facts, combinations, windows: platform === "win32" };
}

/** 覆盖层允许只修改部分字段，合并后则要求所有运行时必需字段存在。 */
function completeSchemaValidator(): Validator {
	const { schema } = configSchema(CONFIG_DEFINITIONS.approvalGate);
	const defs = { ...(schema.$defs as Record<string, object>) };
	for (const [name, required] of Object.entries({
		filePolicy: ["default_action", "facts"], networkPolicy: ["default_action", "facts"],
		fileFact: ["action"], networkFact: ["action"],
		shellPolicy: ["default_action", "facts", "combinations"],
		shellCombination: ["all", "action"],
	})) defs[name] = { ...defs[name], required };
	for (const [name, selectors] of Object.entries({
		fileFact: ["path_globs", "match_all"], networkFact: ["network_scope", "match_all"], shellFact: ["commands", "path_globs", "match_all"],
	})) defs[name] = { ...defs[name], anyOf: selectors.map((key) => ({ required: [key] })) };
	const actionRequiresReason = {
		if: { required: ["action"] },
		then: { required: ["reason"], properties: { reason: { pattern: "\\S" } } },
	};
	for (const name of ["fileFact", "networkFact", "shellFact", "shellCombination"]) {
		defs[name] = { ...defs[name], allOf: [actionRequiresReason] };
	}
	defs.shellCommandMatcher = { ...defs.shellCommandMatcher, oneOf: [{ required: ["command"] }, { required: ["pipeline"] }] };
	return compile({ ...schema, $defs: defs });
}
