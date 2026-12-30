import path from "node:path";
import { powerShellCodeInput, type powerShellCommand, type PowerShellWord } from "../../../../platform/syntax-tree/powershell.ts";
import type { SyntaxNode } from "../../../../platform/syntax-tree/types.ts";
import type { ShellArg, ShellArgv } from "../../types.ts";
import { cmdInput } from "./cmd-input.ts";
import { argumentsFor, changesCommandBindings, contentWriteTarget, modeledCmdlets, outputVariables, standalone, temporaryCommand, wordValues, writesSessionState } from "./commands.ts";
import { guidDirectoryPrefix, invalidate, lookup, variable, type Binding, type Environment, type Flow } from "./state/flow.ts";
import { sensitiveName } from "../../rules/sensitive.ts";
import { visibleFunctions } from "./state/functions.ts";
import { CHOICE_LIMIT, filePath, locationChange, locations, type Location } from "./state/locations.ts";
import { pathResult } from "./queries.ts";
import { scalar } from "./state/values.ts";
import { temporaryFileOperand } from "./data/temp-file.ts";
import { pushUnit, type AnalysisState, type ScriptInput } from "./units.ts";

type ParsedCommand = ReturnType<typeof powerShellCommand>;

function unresolvedArgument({ source, expression }: PowerShellWord, flow: Flow, env: Environment): ShellArg {
	const arg: Exclude<ShellArg, string> = { source, unresolved: true };
	if (!expression) return arg;
	// 紧贴原生程序选项的变量可能属于同一个 token。
	const tokens = expression.type === "command_parameter" || expression.type === "generic_token"
		? Array.from(source.matchAll(/(?<!`)\$(?:env:\w+|\{env:\w+\})/giu), match => match[0])
		: expression.descendantsOfType(["variable", "braced_variable"]).map(node => node.text);
	for (const token of tokens) {
		const key = variable(token, flow);
		if (key?.scope === "env" && sensitiveName.test(key.name) && lookup(key, flow, env).values.some(Boolean)) arg.sensitive = true;
	}
	return arg;
}

function bindOperands({ operator, name, args: rawArgs, hasRedirection }: ParsedCommand, flow: Flow, env: Environment, piped: boolean) {
	const literalName = name.value?.toLowerCase();
	const literalFunction = literalName === undefined ? undefined : visibleFunctions(literalName, flow.functions);
	const cmdletName = literalName === "select" ? "select-object" : literalName;
	const unshadowed = cmdletName !== undefined && flow.uncertain !== "bindings" && !literalFunction?.bodies.length
		&& (cmdletName === literalName || !visibleFunctions(cmdletName, flow.functions).bodies.length);
	const direct = unshadowed && !operator;
	const cmdlet = direct && modeledCmdlets.has(cmdletName);
	const bind = cmdlet || !flow.uncertain && literalFunction?.definite;
	const args = bind ? rawArgs.flatMap(a => a.kind === "parameter" ? [a.name, a.argument] : [a]) : rawArgs;
	// 未识别的命令仍可能绑定公共参数。只有已识别且未被重定义的原生程序不会写输出变量。
	const native = unshadowed && operator !== "." && /(?:\.(?:exe|com|cmd|bat)$|^(?:bun|node|git|pwsh|powershell)$)/u.test(cmdletName);
	const outputs = native ? [] : outputVariables(rawArgs, flow, env);
	const names = wordValues(name, flow, env);
	const keys = names.flatMap(n => n ? [n.toLowerCase()] : []);
	if (keys.includes("select") && !keys.includes("select-object")) keys.push("select-object");
	const bindings = new Map<PowerShellWord, Binding>();
	for (const arg of args) {
		if (arg.value !== undefined || !arg.expression) continue;
		const binding = scalar(arg.expression, flow, env);
		if (binding) bindings.set(arg, binding);
	}
	const variants = argumentsFor(args, bindings, flow, Math.floor(CHOICE_LIMIT / Math.max(1, keys.length)));
	const plain = direct && !hasRedirection;
	const paths = plain && !flow.uncertain && !piped ? pathResult(cmdletName, args, variants, flow) : undefined;
	const guid = paths?.guidOperand;
	// 计算同一命令的其他实参可能重赋值，不能拿求值前的文件身份缩小规则范围。
	const stable = name.value !== undefined && args.every(a => a.value !== undefined || bindings.has(a));
	const target = plain ? contentWriteTarget(cmdletName, rawArgs, bindings) : undefined;
	const writeIndex = target && args.indexOf(target);
	const modeledArgs = new Map<PowerShellWord, Exclude<ShellArg, string>>();
	for (const [i, arg] of args.entries()) {
		const directory = stable && bindings.get(arg)?.tempFileDirectory;
		if (directory) modeledArgs.set(arg, temporaryFileOperand(arg.source, directory));
		else if (i === guid?.index) modeledArgs.set(arg, { source: arg.source, guidPrefix: guid.prefix });
		else if (cmdlet && arg.kind === "list") {
			const elements = arg.elements.map(word => word.value);
			if (elements.every(value => value !== undefined)) modeledArgs.set(arg, { source: arg.source, elements });
		}
	}
	return { args, variants, keys, outputs, paths, modeledArgs, writeIndex, plain, unknownName: names.some(n => !n),
		generatedDirectory: direct && guidDirectoryPrefix(args.at(-1)?.source, flow) !== undefined };
}

export function inspectInvocation(node: SyntaxNode, syntax: ParsedCommand, flow: Flow, piped: boolean,
	input: ScriptInput, state: AnalysisState, describe: (reason: string, start: number, end: number) => string) {
	const { name, operator } = syntax;
	const { args, variants, keys, outputs, paths, modeledArgs, writeIndex, plain, unknownName, generatedDirectory } = bindOperands(syntax, flow, state.env, piped);
	const commands: ShellArgv[] = [];
	if (name.value && syntax.args.some(arg => arg.value === undefined)) {
		const operands = syntax.args.map(arg => {
			const model = modeledArgs.get(arg);
			return arg.value ?? (model?.generatedFile ? model : { source: arg.source });
		});
		for (const key of keys) commands.push([path.win32.basename(key), ...operands]);
	}
	let reason = unknownName || operator === "." ? describe("Dynamic command or script", name.start, name.end) : undefined;
	let argumentNote: string | undefined;
	const literalArgs = args.every(a => a.value !== undefined);
	const knownTopLevel = input.depth === 0 && !reason && !flow.uncertain && !syntax.redirects.length;
	let remember = knownTopLevel && name.value !== undefined && literalArgs && flow.independent && standalone(node);
	let temporary = knownTopLevel && node.parent?.text.trim() === node.text.trim();
	const bodies = new Map<number, SyntaxNode>();
	const scripts = { expression: new Set<string>(), child: new Set<string>(), "static-child": new Set<string>() };
	const before = flow.positions, movements: Location[] = [];
	let stays = false, changesBindings = false, changesState = !name.value || operator === ".";

	for (const key of keys) {
		if (/[/\\:]/u.test(key) && before.some(([cwd]) => typeof cwd !== "string") && filePath(key, undefined) === undefined) reason ??= describe("Unresolved executable path", name.start, name.end);
		const { bodies: definitions, definite } = visibleFunctions(key, flow.functions);
		const local = definitions.length === 1 && definite && !flow.uncertain;
		changesBindings ||= definitions.length > 0 && !local;
		for (const body of definitions) bodies.set(body.id, body);
		for (const values of variants) {
			const operands = args.map((arg, i) => values[i] ?? modeledArgs.get(arg) ?? unresolvedArgument(arg, flow, state.env));
			commands.push([path.win32.basename(key), ...operands]);
			const writePath = writeIndex === undefined ? undefined : operands[writeIndex];
			const providerArgs = writePath === undefined ? operands : [writePath];
			const tempWrite = typeof writePath === "object" && !!writePath.generatedFile;
			if (!local) {
				const inner = cmdInput(key, args, values, before);
				commands.push(...inner);
				if (inner.some(argv => argv.some(arg => typeof arg !== "string"))) remember = false;
			}
			const unresolved = args.find((arg, i) => values[i] === undefined && !modeledArgs.has(arg));
			if (unresolved) {
				argumentNote ??= describe("Unresolved argument", unresolved.start, unresolved.end);
				if (key === "new-item") reason ??= argumentNote;
			}
			const code = powerShellCodeInput(key, args, values);
			if (code) {
				remember = false;
				const staticChild = plain && literalArgs && code.mode === "child" && code.staticScript;
				if (!staticChild) reason ??= describe("Unresolved script input", node.startIndex, node.endIndex);
				if (code.script !== undefined) scripts[staticChild ? "static-child" : code.mode].add(code.script);
			}
			if (changesCommandBindings(key, providerArgs)) {
				changesBindings = true;
				reason ??= describe("Command bindings may change", name.start, name.end);
			}
			changesBindings ||= key.endsWith(".ps1") || /(?:^|\\)(?:update-typedata|remove-typedata|add-member|add-type|using)$/u.test(key);
			const next = locationChange(key, values, before, generatedDirectory);
			if (next) movements.push(...next);
			else stays = true;
			changesState ||= code?.mode === "expression" || !tempWrite && writesSessionState(key, providerArgs, flow);
			temporary &&= !definitions.length && !code && (tempWrite || temporaryCommand(key, values, args, flow, state.env));
		}
	}
	const analysisNote = reason ?? argumentNote;
	pushUnit(state, { action: "execute", target: { kind: "command", value: input.code.slice(node.startIndex, node.endIndex).trim() }, commands,
		directories: before.flatMap(([cwd]) => typeof cwd === "string" ? [cwd] : []),
		remember: remember && !reason && !bodies.size, ...(reason && { analysisFact: "shell.run-opaque-input" }),
		...(analysisNote && { analysisNote }), ...(temporary && !reason && { effect_scope: "temporary" }) });
	for (const target of paths?.directories ?? []) {
		pushUnit(state, { action: "create_directory", target,
			...(!input.depth && input.code === state.display && { source: node.text.trim() }), remember: false });
	}
	return { args, variants, bodies: bodies.values(), scripts, commands, output: paths?.output, applyEffects };

	function applyEffects(after: Flow): void {
		if (movements.length) {
			if (stays) movements.push(...before);
			if (changesState || bodies.size || after.positions !== before) movements.push(...after.positions);
			after.positions = locations(movements);
			after.independent = false;
		}
		for (const output of outputs) {
			if (!output || !/^\w+$/u.test(output)) { changesState = true; continue; }
			// 写入可能失败，保留旧值和新产生的未知值。
			const previous = after.locals.get(output);
			if (previous) after.locals.set(output, { type: "unknown", values: [...new Set([...previous.values, undefined])] });
			after.independent = false;
		}
		if (changesBindings || changesState) invalidate(after, changesBindings || !keys.length || operator === "." ? "bindings" : "state");
	}
}
