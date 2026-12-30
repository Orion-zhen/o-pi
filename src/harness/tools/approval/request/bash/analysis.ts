import { gitScopeVariable } from "../../rules/command-syntax.ts";
import { isOrdinaryVariable, seedStartupVariables, type StartupFacts } from "./startup.ts";
import { expansionWrite, invalidateAssignedVariables, invalidateCommandState, literalTest, plainDeclaration, recordAssignment, traceableBlock, updateUnset } from "./bindings.ts";
import { initialRedirectSites, selectedCaseBody, simpleExpansionSites } from "./simple-expansion.ts";
import { parseSyntaxTree, SyntaxAnalysisTimeoutError } from "../../../../platform/syntax-tree/parser.ts";
import type { SyntaxNode } from "../../../../platform/syntax-tree/types.ts";
import type { ShellUnit, ShellArgv, ShellPipeline } from "../../types.ts";
import {
	commandUnit,
	dynamicCommandUnit,
	resolveShellWord,
	temporaryPathAssignment,
	type CommandFacts,
} from "./command.ts";
import { redirectUnits } from "./redirect.ts";
import { UNKNOWN_DIRECTORY, IncompleteBashAnalysis, cloneContext, contextsForReads, joinPaths, joinDirectories,
	type Directories, type BashAnalysisContext, type ResolvedShellValue } from "./branches.ts";
import { DEFAULT_IFS, allDefined, isPositionalVariable, positionalValues, restorePositionalVariables, setPositionalVariables, shellArgumentValue } from "./state.ts";
import { NUMERIC_FIELD, requiredField, staticSudoCommand, walkNamedNodes, walkCurrentScope } from "./syntax.ts";

const MAX_BASH_UNITS = 256;
const MAX_NESTED_SHELL_DEPTH = 8;

type FunctionBodies = ReadonlyMap<string, readonly SyntaxNode[]>;

interface BashAnalysisState {
	check(): void;
	readonly attributedDeclarations: boolean;
	signal: AbortSignal | undefined;
	depth: number;
	units: ShellUnit[];
	pipelines: ShellPipeline[];
	stage?: { node: number; commands: ShellArgv[] };
	functions: FunctionBodies;
	activeFunctions: Set<string>;
}

type Paths = BashAnalysisContext[];

const BASH_NUMBERS = ["RANDOM", "BASHPID", "PPID", "UID", "EUID"];
function initialVariables(bash: boolean): Map<string, ResolvedShellValue> {
	return new Map(bash ? BASH_NUMBERS.map((name) => [name, shellArgumentValue(NUMERIC_FIELD)]) : []);
}

export type BashRuntime = Pick<BashAnalysisContext, "pathApi" | "isTemporaryPath">;

export async function analyzeBashScript(
	script: string,
	cwd: string,
	output: Pick<BashAnalysisState, "units" | "pipelines" | "signal">,
	startup: StartupFacts | undefined,
	inspectSudo: boolean,
	{ pathApi, isTemporaryPath }: BashRuntime,
): Promise<{ askpassCommand: string | undefined } | undefined> {
	const variables = initialVariables(true);
	if (startup) variables.set("IFS", shellArgumentValue(DEFAULT_IFS));
	try {
		const askpassCommand = await analyzeScript(script, {
			functionNames: new Set(), definitions: new Map(), plainBindings: startup !== undefined, bash: true,
			pathApi, isTemporaryPath, cwd: [{ value: cwd, temporary: isTemporaryPath(cwd) }],
			variables, exitTrap: undefined,
			gitEnvKnown: startup !== undefined && !Object.keys(startup.env).some(name => gitScopeVariable.test(name)),
			...(startup && { usedEnvironment: startup.used }),
		}, 0, output, startup ? { startup: { ...startup, inspectSudo } } : {});
		return { askpassCommand };
	} catch (error) {
		if (error instanceof IncompleteBashAnalysis || error instanceof SyntaxAnalysisTimeoutError) return;
		throw error;
	}
}

async function analyzeScript(
	script: string, entry: BashAnalysisContext, depth: number, output: Pick<BashAnalysisState, "units" | "pipelines" | "signal">,
	{ inherited, startup, cleanChild }: {
		inherited?: Pick<BashAnalysisState, "functions" | "attributedDeclarations">;
		startup?: StartupFacts & { inspectSudo: boolean };
		cleanChild?: boolean;
	},
): Promise<string | undefined> {
	if (script.includes("\0") || depth > MAX_NESTED_SHELL_DEPTH) throw new IncompleteBashAnalysis();
	const document = await parseSyntaxTree("bash", script, output.signal);
	if (document === undefined) throw new IncompleteBashAnalysis();
	try {
		if (document.root.hasError) throw new IncompleteBashAnalysis();
		const state: BashAnalysisState = {
			attributedDeclarations: inherited?.attributedDeclarations === true || document.root.descendantsOfType("declaration_command").length > 0,
			depth, check: document.check,
			units: output.units, pipelines: output.pipelines, signal: output.signal,
			functions: collectFunctions(document.root, document.check, inherited?.functions),
			activeFunctions: new Set(),
		};
		const context = {
			...entry,
			functionNames: new Set([...entry.functionNames, ...state.functions.keys()]),
			simpleSites: startup ? simpleExpansionSites(document.root.namedChildren, document.check, entry.pathApi.sep === "/")
				: cleanChild ? initialRedirectSites(document.root.namedChildren) : undefined,
		};
		if (startup) seedStartupVariables(document.root, document.check, context.variables, startup.env);
		const paths = await analyzeNode(document.root, [context], state);
		await analyzeExitTraps(paths, state);
		if (startup?.inspectSudo) return staticSudoCommand(script, document.root);
	} finally {
		document.dispose();
	}
}

async function analyzeNodes(nodes: readonly SyntaxNode[], paths: Paths, state: BashAnalysisState): Promise<Paths> {
	for (const node of nodes) {
		if (!paths.length) break;
		paths = await analyzeNode(node, paths, state);
	}
	return paths;
}

async function analyzeNode(node: SyntaxNode, paths: Paths, state: BashAnalysisState): Promise<Paths> {
	const outcomes: Paths = [];
	for (const path of paths) {
		state.check();
		outcomes.push(...await analyzeOne(node, path, state));
	}
	return node.nextSibling?.type === "&" ? paths : joinPaths(outcomes);
}

async function analyzeOne(node: SyntaxNode, context: BashAnalysisContext, state: BashAnalysisState): Promise<Paths> {
	const modified = expansionWrite(node, context);
	if (modified) { context = cloneContext(context); context.variables.delete(modified); }
	if (context.locals && node.type === "declaration_command" && node.firstChild?.type === "local") {
		const locals = new Map(context.locals);
		for (const child of node.namedChildren) {
			const name = child.childForFieldName("name")?.text;
			if (name && !locals.has(name)) locals.set(name, context.variables.get(name));
		}
		context = { ...context, locals };
	}
	if (node.type === "declaration_command") {
		const plain = plainDeclaration(node);
		const kind = node.firstChild?.type;
		const ordinaryExport = kind === "export" && !context.functionNames.has("export") && node.namedChildren.every(child =>
			isOrdinaryVariable(child.childForFieldName("name")?.text ?? child.text));
		context = { ...context, gitEnvKnown: context.gitEnvKnown && plain,
			plainBindings: context.plainBindings && plain && (kind === "local" || ordinaryExport) };
	}
	if (node.type === "command" || node.type === "variable_assignment" || node.type === "file_redirect") {
		return (await analyzeSimpleUnits(node, cloneContext(context), state)).paths;
	}
	if (node.type === "unset_command") {
		const paths = await analyzeFunctionCall({ program: "unset", args: node.namedChildren.map((child) => ({ source: child.text })) }, cloneContext(context), state);
		for (const path of paths) {
			updateUnset(node, path, !state.attributedDeclarations);
			await analyzeEmbeddedShell(node, path, state);
		}
		return paths;
	}
	if (node.type === "function_definition") {
		const definitions = new Map(context.definitions).set(requiredField(node, "name").text, [requiredField(node, "body")]);
		return [{ ...context, definitions }];
	}
	if (node.type === "if_statement") return analyzeIfStatement(node, context, state);
	if (node.type === "case_statement") return analyzeCaseStatement(node, context, state);
	if (node.type === "for_statement") return analyzeForStatement(node, context, state);
	if (node.type === "while_statement" || node.type === "c_style_for_statement") return analyzeUncertainLoop(node, node.namedChildren, context, state);
	if (node.type === "list" || node.type === "redirected_statement") {
		const [success, failure] = await analyzeOutcomes(node, [context], state);
		return joinPaths([...success, ...failure]);
	}
	if (node.type === "pipeline") {
		const stages: ShellArgv[][] = [];
		state.pipelines.push({ stages, unit: { action: "execute", target: { kind: "command", value: node.text }, remember: false } });
		let stage = [context];
		for (const child of node.namedChildren) {
			if (child.type === "comment") continue;
			const commands: ShellArgv[] = [];
			stages.push(commands);
			stage = await analyzeNode(child, [context], { ...state, stage: { node: child.id, commands } });
		}
		if (node.nextSibling?.type === "&" && stages.filter((variants) => variants.some(([program]) => state.activeFunctions.has(program))).length >= 2) {
			pushUnit(state, { action: "execute", target: { kind: "command", value: node.text }, analysisFact: "system.disrupt-host", remember: false });
		}
		// lastpipe 可能让最后一段修改当前 Shell。
		return joinPaths([context, ...stage]);
	}
	if (node.type === "subshell" || isSubstitution(node)) {
		const nested = await analyzeNodes(node.namedChildren, [{ ...context, exitTrap: undefined }], state);
		await analyzeExitTraps(nested, state);
		return [context];
	}
	return analyzeNodes(node.namedChildren, [context], state);
}

async function analyzeSimpleUnits(
	node: SyntaxNode, context: BashAnalysisContext, state: BashAnalysisState,
): Promise<{ paths: Paths; cdTarget?: Directories }> {
	if (/[=+\-]/u.test(node.text)) for (const child of walkCurrentScope(node, state.check)) {
		const modified = expansionWrite(child, context);
		if (modified) context.variables.delete(modified);
	}
	const contexts = contextsForReads(context, variableReads(node, state.check));
	if (node.type === "command") {
		const assignments = node.namedChildren.filter((child) => child.type === "variable_assignment");
		const calls = contexts.map((variant) => {
			const invocation = assignments.length ? cloneContext(variant) : variant;
			for (const assignment of assignments) recordAssignment(assignment, invocation);
			return { variant, invocation, command: commandUnit(node, variant, invocation) };
		});
		const seenOpaque = new Map<string, ShellArgv[]>();
		function append(unit: ReturnType<typeof dynamicCommandUnit>, stage?: ShellArgv[]): void {
			if (!unit) return;
			if (contexts.length > 1 && unit.analysisFact) {
				const key = JSON.stringify([unit.commands, unit.directories, unit.remember, unit.effect_scope]);
				const previous = seenOpaque.get(key);
				if (previous) { stage?.push(...previous); return; }
				seenOpaque.set(key, unit.commands);
			}
			pushUnit(state, unit);
			stage?.push(...unit.commands);
		}
		const pipeline = inPipeline(node);
		const stage = state.stage && belongsToStage(node, state.stage.node) ? state.stage.commands : undefined;
		if (contexts.length > 1 && (pipeline || calls.some(({ command }) => !command.concreteExecution))) append(dynamicCommandUnit(node, context));
		const checkedDirectories = new Set<Directories>();
		const destinations = [];
		const paths: Paths = [];
		for (const { variant, invocation, command } of calls) {
			state.check();
			// 清空变量后，候选上下文之间只有工作目录会影响命令展开。
			if (pipeline && context.usedEnvironment && command.checkWithoutVariables && !checkedDirectories.has(variant.cwd)) {
				checkedDirectories.add(variant.cwd);
				append(dynamicCommandUnit(node, { ...variant, variables: new Map() }));
			}
			append(command.unit, stage);
			paths.push(...await analyzeCommand(node, variant, invocation, command, state));
			// 同名函数可能取代内建 cd，不能按内建命令的退出状态收窄。
			destinations.push(variant.functionNames.has(command.invoked.program ?? "") ? undefined : command.cdTarget);
		}
		return { paths: joinPaths(paths), ...(allDefined(destinations) && { cdTarget: joinDirectories(destinations.flat()) }) };
	}
	for (const variant of contexts) {
		if (node.type === "file_redirect") {
			for (const unit of redirectUnits(node, variant)) pushUnit(state, unit, node.text);
		}
		await analyzeEmbeddedShell(node, variant, state);
		if (node.type === "variable_assignment") recordAssignment(node, variant);
	}
	return { paths: joinPaths(contexts) };
}

async function analyzeCommand(
	node: SyntaxNode, context: BashAnalysisContext, invocation: BashAnalysisContext,
	command: ReturnType<typeof commandUnit>, state: BashAnalysisState,
): Promise<Paths> {
	if (command.nestedShell !== undefined) {
		const nestedContext: BashAnalysisContext = {
			functionNames: context.functionNames, definitions: new Map(), plainBindings: false, bash: command.nestedShell.bash,
			gitEnvKnown: false,
			pathApi: context.pathApi, isTemporaryPath: context.isTemporaryPath, cwd: context.cwd,
			variables: initialVariables(command.nestedShell.bash),
			exitTrap: undefined,
		};
		setPositionalVariables(nestedContext.variables, command.nestedShell.args);
		const cleanChild = context.simpleSites?.has(node.id) === true && !context.functionNames.has("bash");
		await analyzeScript(command.nestedShell.script, nestedContext, state.depth + 1, state, { cleanChild });
	}
	await analyzeEmbeddedShell(node, context, state);
	handleExitTrap(command.invoked, context);
	if (command.invoked.program === "exit") {
		await analyzeExitTraps([invocation], state);
		if (terminatingExit(node, context)) return [];
	}
	const paths = await analyzeFunctionCall({ ...command.invoked, args: command.fields }, context, state, invocation);
	for (const path of paths) {
		const direct = node.childForFieldName("name")?.text === command.invoked.program;
		invalidateCommandState(command.invoked, path, direct ? command.fields : undefined);
		if (command.cdTarget !== undefined) path.cwd = joinDirectories([...path.cwd, ...command.cdTarget]);
	}
	return paths;
}

function* variableReads(node: SyntaxNode, check: () => void): Generator<string> {
	const stack = [node];
	for (let child = stack.pop(); child !== undefined; child = stack.pop()) {
		check();
		if (isSubstitution(child)) continue;
		stack.push(...child.namedChildren);
		if (child.type !== "variable_name") continue;
		if (child.parent?.type === "variable_assignment" && !child.parent.children.some(c => c.type === "+=")) continue;
		yield child.text;
	}
}

async function analyzeIfStatement(
	node: SyntaxNode,
	context: BashAnalysisContext,
	state: BashAnalysisState,
): Promise<Paths> {
	let remaining = [context];
	const branches: Paths = [];
	for (const clause of [node, ...node.namedChildren.filter((child) => child.type === "elif_clause")]) {
		const children = clause.children;
		const then = children.findIndex((child) => child.type === "then");
		const conditions = children.slice(0, then).filter((child) => child.isNamed && child.type !== "comment");
		const last = conditions.pop();
		if (!last) throw new Error(`Missing Bash condition in ${clause.type}.`);
		const entry = await analyzeNodes(conditions, remaining, state);
		const [ok, fail] = last.nextSibling?.type === "&"
			? [await analyzeNode(last, entry, state), entry]
			: await analyzeOutcomes(last, entry, state);
		const body = children.slice(then + 1).filter((child) => child.isNamed && child.type !== "elif_clause" && child.type !== "else_clause");
		branches.push(...await analyzeNodes(body, ok, state));
		if (!fail.length) return joinPaths(branches);
		remaining = fail;
	}
	const alternative = node.namedChildren.find((child) => child.type === "else_clause");
	if (alternative !== undefined) remaining = await analyzeNode(alternative, remaining, state);
	return joinPaths([...remaining, ...branches]);
}

async function analyzeCaseStatement(
	node: SyntaxNode,
	context: BashAnalysisContext,
	state: BashAnalysisState,
): Promise<Paths> {
	const subject = requiredField(node, "value");
	const selected = selectedCaseBody(node, subject, context, state.check);
	if (selected !== undefined) {
		const branch = { ...context, simpleSites: simpleExpansionSites(selected, state.check, context.pathApi.sep === "/") };
		const paths = await analyzeNodes(selected, [branch], state);
		return paths.map((path) => ({ ...path, simpleSites: context.simpleSites }));
	}
	await analyzeEmbeddedShell(subject, context, state);
	const branches: Paths = [];
	let exhaustive = false;
	let fallthrough: Paths = [];
	for (const item of node.namedChildren.filter((child) => child.type === "case_item")) {
		let branch = joinPaths([context, ...fallthrough]);
		for (const child of item.namedChildren) {
			if (child.type === "word" || child.type === "extglob_pattern") {
				if (child.text === "*") exhaustive = true;
				continue;
			}
			branch = await analyzeNode(child, branch, state);
		}
		branches.push(...branch);
		if (item.children.some((child) => child.type === ";&" || child.type === ";;&")) {
			fallthrough = joinPaths([...fallthrough, ...branch]);
		}
	}
	return joinPaths(exhaustive ? branches : [context, ...branches]);
}

async function analyzeUncertainLoop(
	node: SyntaxNode,
	children: readonly SyntaxNode[],
	context: BashAnalysisContext,
	state: BashAnalysisState,
): Promise<Paths> {
	// 轮数未知时，从每个 EXIT 动作新增的可达目录继续分析。
	const initial = cloneContext(context);
	if (node.descendantsOfType("function_definition").length) initial.plainBindings = false;
	invalidateAssignedVariables(node, initial, state.check);
	let reached = [initial];
	let pending = reached;
	while (pending.length) {
		const outcomes = await analyzeNodes(children, pending, state);
		const widened = outcomes.map(cloneContext);
		for (const path of widened) invalidateAssignedVariables(node, path, state.check);
		const next = joinPaths([...reached, ...widened]);
		pending = [];
		for (const path of next) {
			const prior = reached.find((item) => item.exitTrap === path.exitTrap);
			if (prior?.cwd.includes(UNKNOWN_DIRECTORY)) continue;
			const cwd = path.cwd.filter((dir) => !prior?.cwd.some((old) => old.value === dir.value));
			if (cwd.length) pending.push({ ...path, cwd });
		}
		reached = next;
	}
	return reached;
}

async function analyzeForStatement(
	node: SyntaxNode,
	context: BashAnalysisContext,
	state: BashAnalysisState,
): Promise<Paths> {
	const variable = requiredField(node, "variable").text;
	const body = requiredField(node, "body");
	const words = node.childrenForFieldName("value");
	for (const word of words) await analyzeEmbeddedShell(word, context, state);
	const values = !words.length && !node.children.some(n => n.type === "in") ? positionalValues(context)?.map(shellArgumentValue) : words.map(word => resolveShellWord(word, context));
	if (values?.length === 0) return [context];
	if (!values || !allDefined(values) || variable !== "IFS" && !isOrdinaryVariable(variable)) {
		return analyzeUncertainLoop(node, [body], context, state);
	}
	const loopVariables = new Set(context.loopVariables).add(variable);
	async function iterate(paths: Paths, value: ResolvedShellValue): Promise<Paths> {
		for (const path of paths) path.variables.set(variable, value);
		const outcomes = await analyzeNode(body, paths.map(path => ({ ...path, loopVariables })), state);
		return outcomes.map(path => ({ ...path, loopVariables: context.loopVariables }));
	}
	if (traceableBlock(body, context, state.check) && isOrdinaryVariable(variable)) {
		let paths = [cloneContext(context)];
		for (const value of values) paths = await iterate(paths, value);
		return paths;
	}
	const iterations: Paths = [context];
	let prior: Paths = [];
	for (const value of values) {
		const entry = joinPaths([cloneContext(context), ...prior]);
		prior = await iterate(entry, value);
		iterations.push(...prior);
	}
	const paths = joinPaths(iterations);
	for (const path of paths) {
		path.variables.delete(variable);
		invalidateAssignedVariables(body, path, state.check);
	}
	return paths;
}

async function analyzeOutcomes(
	node: SyntaxNode,
	entries: Paths,
	state: BashAnalysisState,
	redirects: readonly SyntaxNode[] = [],
): Promise<[success: Paths, failure: Paths]> {
	if (!entries.length) return [[], []];
	state.check();
	if (node.type === "redirected_statement") {
		const body = node.childForFieldName("body");
		const pending = [...node.childrenForFieldName("redirect"), ...redirects];
		if (body !== null) return analyzeOutcomes(body, entries, state, pending);
		await analyzeNodes(pending, entries, state);
		return [entries, entries];
	}
	if (node.type === "list") {
		const [left, right] = node.namedChildren.filter((child) => child.type !== "comment");
		const and = node.children.some((child) => child.type === "&&");
		if (left === undefined || right === undefined) throw new Error("Missing Bash list operand");
		const [ok, fail] = await analyzeOutcomes(left, entries, state);
		if (and) {
			const [rightOk, rightFail] = await analyzeOutcomes(right, ok, state, redirects);
			return [rightOk, joinPaths([...fail, ...rightFail])];
		}
		const [rightOk, rightFail] = await analyzeOutcomes(right, fail, state, redirects);
		return [joinPaths([...ok, ...rightOk]), rightFail];
	}
	const success: Paths = [], failure: Paths = [];
	for (const entry of entries) {
		const { paths, cdTarget } = node.type === "command"
			? await analyzeSimpleUnits(node, cloneContext(entry), state)
			: { paths: await analyzeNode(node, [entry], state), cdTarget: undefined };
		// 重定向在命令生效前展开。失败时命令可能没有执行。
		await analyzeNodes(redirects, [entry], state);
		if (!paths.length && !redirects.length) continue;
		const constant = entry.plainBindings && !redirects.length;
		const temp = constant && mktempVariable(node, entry);
		if (temp) {
			// mktemp 失败时赋值仍生效，空输出会覆盖旧值。
			success.push(...paths);
			for (const path of paths) {
				const empty = cloneContext(path);
				empty.variables.set(temp, shellArgumentValue(""));
				failure.push(empty);
			}
			continue;
		}
		const test = constant && !entry.functionNames.has(node.text) && /^(?::|true|false)$/u.test(node.text) ? node.text !== "false"
			: constant ? literalTest(node) : undefined;
		if (test !== true) failure.push(entry);
		for (const path of paths) {
			if (test !== false) success.push(cdTarget ? { ...path, cwd: cdTarget } : path);
			if (test !== true) failure.push(cdTarget ? { ...path, cwd: entry.cwd } : path);
		}
	}
	return [joinPaths(success), joinPaths(failure)];
}

function mktempVariable(node: SyntaxNode, context: BashAnalysisContext): string | undefined {
	if (node.type !== "variable_assignment") return;
	const name = requiredField(node, "name").text;
	const rhs = node.childForFieldName("value");
	if (rhs && isOrdinaryVariable(name) && node.text.startsWith(`${name}=`) && temporaryPathAssignment(rhs, context)) return name;
}

function terminatingExit(node: SyntaxNode, context: BashAnalysisContext): boolean {
	return context.plainBindings && !context.functionNames.has("exit") && context.exitTrap === undefined && /^exit(?:[ \t]+\d+)?$/u.test(node.text);
}

// 单个候选不能代表整条管道。
function inPipeline(node: SyntaxNode): boolean {
	for (let parent = node.parent; parent !== null; parent = parent.parent) if (parent.type === "pipeline") return true;
	return false;
}

// 分组内的命令共享该阶段的管道。参数里的替换有独立的输入输出，不归入外层阶段。
function belongsToStage(node: SyntaxNode, stage: number): boolean {
	for (let current: SyntaxNode | null = node; current !== null; current = current.parent) {
		if (current.id === stage) return true;
		if (isSubstitution(current) || current.type === "pipeline") return false;
	}
	return false;
}

function isSubstitution(node: SyntaxNode): boolean {
	return node.type === "command_substitution" || node.type === "process_substitution";
}

async function analyzeEmbeddedShell(
	node: SyntaxNode,
	context: BashAnalysisContext,
	state: BashAnalysisState,
): Promise<void> {
	if (isSubstitution(node)) {
		await analyzeNode(node, [context], state);
		return;
	}
	for (const child of node.namedChildren) await analyzeEmbeddedShell(child, context, state);
}

function collectFunctions(root: SyntaxNode, check: () => void, inherited?: FunctionBodies): FunctionBodies {
	const functions = new Map<string, SyntaxNode[]>();
	for (const [name, bodies] of inherited ?? []) functions.set(name, [...bodies]);
	for (const node of walkNamedNodes(root, check)) {
		if (node.type !== "function_definition") continue;
		const name = requiredField(node, "name").text;
		const bodies = functions.get(name) ?? [];
		bodies.push(requiredField(node, "body"));
		functions.set(name, bodies);
	}
	return functions;
}

async function analyzeFunctionCall(
	facts: CommandFacts,
	context: BashAnalysisContext,
	state: BashAnalysisState,
	invocation = context,
): Promise<Paths> {
	const name = facts.program;
	if (name === undefined || state.activeFunctions.has(name)) return [context];
	const definitions = context.plainBindings ? context.definitions.get(name) : state.functions.get(name);
	if (!definitions) return [context];
	state.activeFunctions.add(name);
	const outcomes: Paths = [];
	for (const body of definitions) {
		if (!body) { outcomes.push(context); continue; }
		const functionContext = cloneContext(invocation);
		setPositionalVariables(functionContext.variables, facts.args);
		const traced = invocation === context && traceableBlock(body, context, state.check);
		if (traced) functionContext.locals = new Map(); else delete functionContext.locals;
		const paths = await analyzeNode(body, [functionContext], state);
		if (traced) {
			for (const path of paths) {
				const variables = new Map(path.variables);
				for (const [key, saved] of path.locals ?? []) {
					if (saved === undefined) variables.delete(key); else variables.set(key, saved);
				}
				restorePositionalVariables(variables, context.variables);
				const restored = { ...path, variables };
				if (context.locals) restored.locals = context.locals; else delete restored.locals;
				outcomes.push(restored);
			}
			continue;
		}
		const caller = cloneContext(context);
		invalidateAssignedVariables(body, caller, state.check, true);
		for (const path of paths) {
			// 位置参数恢复调用者的绑定。嵌套函数已使其失效的普通变量不能恢复。
			const variables = new Map(caller.variables);
			for (const name of variables.keys()) if (!path.variables.has(name) && !isPositionalVariable(name)) variables.delete(name);
			outcomes.push({ ...caller, variables, definitions: path.definitions, plainBindings: caller.plainBindings && path.plainBindings, gitEnvKnown: caller.gitEnvKnown && path.gitEnvKnown, exitTrap: path.exitTrap, cwd: joinDirectories([...caller.cwd, ...path.cwd]) });
		}
	}
	state.activeFunctions.delete(name);
	return joinPaths(outcomes);
}

function handleExitTrap(facts: CommandFacts, context: BashAnalysisContext): void {
	if (facts.program !== "trap" || facts.args.length < 2) return;
	const action = facts.args[0];
	if (typeof action !== "string" || !facts.args.slice(1).some((signal) => signal === "EXIT" || signal === "0")) return;
	context.exitTrap = action === "-" ? undefined : action;
}

async function analyzeExitTraps(paths: Paths, state: BashAnalysisState): Promise<void> {
	for (const context of paths) {
		const action = context.exitTrap;
		if (action === undefined) continue;
		await analyzeScript(action, { ...context, exitTrap: undefined }, state.depth + 1, state, { inherited: state });
	}
}

function pushUnit(state: BashAnalysisState, unit: ShellUnit, source = unit.target.value): void {
	if (state.units.length >= MAX_BASH_UNITS) throw new IncompleteBashAnalysis();
	if (state.depth === 0) unit.source = source;
	state.units.push(unit);
}
