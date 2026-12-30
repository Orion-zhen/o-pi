import type { ShellArg } from "../../types.ts";
import type { SyntaxNode } from "../../../../platform/syntax-tree/types.ts";
import type { PowerShellWord } from "../../../../platform/syntax-tree/powershell.ts";
import { gitScopeVariable, temporaryGitDirectories } from "../../rules/command-syntax.ts";
import { filePath } from "./state/locations.ts";
import { temporaryFileVariable, variable, type Binding, type Environment, type Flow, type Scalar } from "./state/flow.ts";
import { scalar } from "./state/values.ts";

// 这些命令按 PowerShell 参数绑定，而非原生进程的 argv 解释冒号和逗号。
export const modeledCmdlets = new Set(["invoke-webrequest", "invoke-restmethod", "iwr", "irm", "get-command", "write-output", "get-item", "get-content", "set-content", "add-content", "out-file", "get-date", "get-childitem", "resolve-path", "join-path", "new-item", "set-location", "push-location", "pop-location", "remove-item", "select-object", "select-string", "sort-object", "where-object", "foreach-object", "out-string"]);

export function wordValues(word: Pick<PowerShellWord, "value" | "expression">, flow: Flow, env: Environment): Scalar[] {
	if (word.value !== undefined) return [word.value];
	return (word.expression && scalar(word.expression, flow, env)?.values) ?? [undefined];
}

type ArgumentBindings = ReadonlyMap<PowerShellWord, Binding>;

export function argumentsFor(words: PowerShellWord[], bindings: ArgumentBindings, flow: Flow, limit: number): Scalar[][] {
	let variants: Scalar[][] = [[]];
	const slots = new Map<string, number>();
	for (const [i, word] of words.entries()) {
		const key = word.value === undefined && variable(word.source, flow);
		const id = key ? `${key.scope}:${key.name}` : undefined;
		// 两次读取之间若有未建模的表达式，不假定变量仍取同一候选。
		if (!id && word.value === undefined) slots.clear();
		const slot = id === undefined ? undefined : slots.get(id);
		if (slot !== undefined) { for (const args of variants) args.push(args[slot]); continue; }
		const values = word.value === undefined ? bindings.get(word)?.values ?? [undefined] : [word.value];
		if (id && values.length > 1) slots.set(id, i);
		// 只放弃当前参数的精确值，后面的字面参数仍参与规则匹配。
		if (values.length > 1 && variants.length * values.length <= limit) variants = variants.flatMap(args => values.map(value => [...args, value]));
		else for (const args of variants) args.push(values.length === 1 ? values[0] : undefined);
	}
	return variants;
}

export function standalone(node: SyntaxNode): boolean {
	let parent = node.parent;
	while (parent?.type === "pipeline_chain" || parent?.type === "pipeline") {
		if (parent.text.trim() !== node.text.trim()) return false;
		parent = parent.parent;
	}
	return parent?.type === "statement_list" && parent.parent?.type === "program";
}

// 名称表的显式变更与普通命令的未知副作用分开处理。模块限定名和内置别名同样有效。
const bindingCommands = new Set([
	"set-alias", "sal", "new-alias", "nal", "remove-alias", "import-alias", "ipal",
	"import-module", "ipmo", "remove-module", "rmo", "new-module", "import-pssession", "add-pssnapin", "remove-pssnapin",
]);
const providerWriters = new Set([
	"set-item", "si", "new-item", "ni", "remove-item", "ri", "rm", "del", "erase", "rd", "rmdir", "clear-item", "cli",
	"copy-item", "cpi", "cp", "copy", "move-item", "mi", "mv", "move", "rename-item", "rni", "ren",
	"set-content", "sc", "add-content", "ac", "clear-content", "clc",
]);
export function changesCommandBindings(name: string, args: ShellArg[]): boolean {
	const cmd = name.slice(name.lastIndexOf("\\") + 1);
	return bindingCommands.has(cmd) || providerWriters.has(cmd) && args.some(a => typeof a === "string" && /(?:^|\\|::)(?:alias|function):/iu.test(a));
}

export function writesSessionState(name: string, args: ShellArg[], flow: Flow): boolean {
	const cmd = name.slice(name.lastIndexOf("\\") + 1);
	return /^(?:(?:set|new|remove|clear)-variable|sv|set|nv|rv|clv)$/u.test(cmd)
		|| /^(?:new-psdrive|remove-psdrive|ndr|rdr|mount)$/u.test(cmd)
		|| providerWriters.has(cmd) && (flow.positions.some(([cwd]) => typeof cwd !== "string")
			|| args.some(a => typeof a === "string" ? /(?:^|\\|::)(?:env|variable):/iu.test(a) : !a.generatedFile));
}

const variableOptions = ["outvariable", "errorvariable", "warningvariable", "informationvariable", "pipelinevariable"];

// 公共参数可以把输出写入调用方变量。只读取参数节点，不把引号里的普通字符串当作选项。
export function outputVariables(words: PowerShellWord[], flow: Flow, env: Environment): Set<Scalar> {
	const names = new Set<Scalar>();
	for (const [i, word] of words.entries()) {
		const option = word.kind === "parameter" ? word.name : word;
		if (option.expression?.type !== "command_parameter") continue;
		const flag = option.source.slice(1).toLowerCase();
		if (!/^(?:ov|ev|wv|iv|pv)$/u.test(flag) && !(flag.includes("v") && variableOptions.some(name => name.startsWith(flag)))) continue;
		const operand = word.kind === "parameter" ? word.argument : words[i + 1];
		for (const name of operand ? wordValues(operand, flow, env) : []) names.add(name?.replace(/^\+/u, "").toLowerCase());
	}
	return names;
}

export function contentWriteTarget(name: string, words: PowerShellWord[], bindings: ArgumentBindings): PowerShellWord | undefined {
	const out = name === "out-file";
	if (!out && name !== "set-content" && name !== "add-content") return;
	const named: { path?: PowerShellWord; value?: PowerShellWord } = {}, positional: PowerShellWord[] = [];
	const rest = words.values();
	for (const word of rest) {
		const option = word.kind === "parameter" ? word.name : word;
		if (option.expression?.type !== "command_parameter") { positional.push(word); continue; }
		const flag = option.source.toLowerCase();
		if (flag === "-force" || flag === "-nonewline" || out && flag === "-append") {
			if (word.kind === "parameter") return;
			continue;
		}
		const key = flag === "-literalpath" || flag === (out ? "-filepath" : "-path") ? "path" : flag === (out ? "-inputobject" : "-value") ? "value" : undefined;
		if (!key || named[key]) return;
		const operand = word.kind === "parameter" ? word.argument : rest.next().value;
		if (!operand || operand.expression?.type === "command_parameter" || operand.kind === "parameter") return;
		named[key] = operand;
	}
	const dest = named.path ?? positional.shift(), value = named.value ?? positional.shift();
	if (!dest || positional.length || dest.value === undefined && !bindings.has(dest)) return;
	// 未建模的内容表达式可能在绑定路径前改写变量。
	if (value && value.value === undefined && bindings.get(value)?.type !== "string") return;
	return dest;
}

export function temporaryCommand(name: string, args: Scalar[], words: PowerShellWord[], flow: Flow, env: Environment): boolean {
	const { positions, env: assigned } = flow;
	if (name === "git" || name === "git.exe") {
		if (!args.every(a => a !== undefined)) return false;
		const directories = temporaryGitDirectories(args);
		if (!directories || env.values.keys().some(k => gitScopeVariable.test(k)) || assigned.keys().some(k => gitScopeVariable.test(k))) return false;
		let dirs = positions.map(p => p[0]);
		for (const dest of directories) dirs = dirs.map(dir => filePath(dest, dir));
		return dirs.every(dir => typeof dir === "string" && env.site.isTemporaryPath(dir));
	}
	if (name !== "remove-item") return false;
	const operands = words.flatMap((w, i) => w.expression?.type === "command_parameter" && /^-(?:force|recurse|path|literalpath)$/iu.test(w.source) ? [] : [i]);
	const [i] = operands;
	if (operands.length !== 1 || i === undefined) return false;
	const a = args[i], word = words[i];
	if (word && temporaryFileVariable(word.source, flow)) return true;
	return a !== undefined && !a.startsWith("-") && positions.every(([cwd]) => {
		const dest = filePath(a, cwd);
		return dest !== undefined && env.site.isTemporaryPath(dest);
	});
}
