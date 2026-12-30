import { powerShellCommand, powerShellRedirect, staticPowerShellWord, type PowerShellRedirect, type PowerShellWord } from "../../../../platform/syntax-tree/powershell.ts";
import type { SyntaxNode, SyntaxTreeDocument } from "../../../../platform/syntax-tree/types.ts";
import type { ShellArgv } from "../../types.ts";
import { wordValues } from "./commands.ts";
import { inspectInvocation } from "./invocation.ts";
import { callbacks, forEach, scoped, statementBlock, tryStatement, type Branch, type Evaluation, type Execution } from "./control.ts";
import { fileReadCommands } from "./data/file-read.ts";
import { temporaryFileDirectory, temporaryFileMutation, temporaryFileTarget } from "./data/temp-file.ts";
import { bindFunction, collectFunctions, declareFunction } from "./state/functions.ts";
import { CHOICE_LIMIT, IncompletePowerShellAnalysis } from "./state/locations.ts";
import { applyAssignment, fork, invalidate, merge, variable, variableType, type Binding, type Flow, type Scalar } from "./state/flow.ts";
import { INPUT_LIMIT, pushUnit, writeRedirect, type AnalysisState, type ScriptInput } from "./units.ts";
import { conditionValue, loopValues, scalar, unwrap } from "./state/values.ts";
import { dataTypes } from "./data/members.ts";

interface CommandResult { commands: ShellArgv[]; output: Binding | undefined }

export function analyzePowerShell(tree: SyntaxTreeDocument, input: ScriptInput, state: AnalysisState, script: string): void {
	const { pipelines, pending, env } = state;
	const { code: source } = input;
	const { check } = tree;
	const { dataType, member } = dataTypes(tree);
	const active = new Set<number>();
	const entryCwd = input.flow.positions[0]?.[0];
	const processCwd = input.depth === 0 && typeof entryCwd === "string" ? entryCwd : undefined;

	function describe(reason: string, start: number, end: number) {
		const location = ` at ${source.slice(0, start).split("\n").length}:${start - source.lastIndexOf("\n", start - 1)}`;
		const snippet = !input.depth && source === state.display ? source.slice(start, Math.min(end, start + 80)) : undefined;
		return `${input.depth ? "Nested PowerShell: " : ""}${reason}${location}${snippet ? `: ${snippet}` : "."}`;
	}
	function opaque(node: SyntaxNode, reason: string) {
		pushUnit(state, { action: "execute", target: { kind: "command", value: node.text }, remember: false,
			analysisFact: "shell.run-opaque-input", analysisNote: describe(reason, node.startIndex, node.endIndex) });
	}

	function* visitChildren(node: SyntaxNode, branch: Branch, depth: number): Execution {
		for (const child of node.namedChildren) if (!(yield* visit(child, branch, depth + 1))) return;
		return branch.flow;
	}

	function redirect(word: PowerShellRedirect, flow: Flow): void {
		if ("attachedOperand" in word) {
			// 紧贴操作符的目标在主语法树中是单一 token。用同一语法解析其标量，不把目标作为脚本访问。
			if (pending.length >= INPUT_LIMIT) { writeRedirect({ source: word.source, value: undefined }, flow, input.depth, state); return; }
			pending.push({ kind: "redirect", code: word.attachedOperand, source: word.source, depth: input.depth, flow: fork(flow, "detached") });
			return;
		}
		writeRedirect(word, flow, input.depth, state);
	}

	function* invoke(body: SyntaxNode, words: PowerShellWord[], variants: Scalar[][], parent: Branch, depth: number, dot: boolean): Execution {
		if (active.has(body.id)) { opaque(body, "Recursive function call"); invalidate(parent.flow); return parent.flow; }
		active.add(body.id);
		const child = { flow: fork(parent.flow), inLoop: dot && parent.inLoop };
		function* call(): Execution {
			child.flow.independent = false;
			const strings = words.map(w => w.expression !== undefined && scalar(w.expression, parent.flow, env)?.type === "string");
			const block = body.namedChildren.find(n => n.type === "script_block");
			if (!bindFunction(body, words, variants, strings, child.flow)) {
				invalidate(child.flow);
				const params = body.namedChildren.find(n => n.type === "function_parameter_declaration") ?? block?.namedChildren.find(n => n.type === "param_block");
				if (params) yield* embedded(params, child, depth + 1);
			}
			return block ? yield* visit(block, child, depth) : child.flow;
		}
		const next = yield* scoped(dot ? "current" : "function", parent.flow, call());
		active.delete(body.id);
		return next;
	}

	function queueScript(node: SyntaxNode, code: string, flow: Flow, mode: "expression" | "child" | "static-child"): boolean {
		if (input.depth >= 8 || pending.length >= INPUT_LIMIT) { opaque(node, "Nested script limit reached"); return false; }
		const child = fork(flow, mode === "expression" ? "detached" : "process");
		if (mode !== "static-child") invalidate(child);
		pending.push({ kind: "script", code, depth: input.depth + 1, flow: child });
		return true;
	}

	function* command(node: SyntaxNode, branch: Branch, depth: number, piped: boolean): Evaluation<CommandResult> {
		yield ["error", branch.flow];
		const syntax = powerShellCommand(node, script, check);
		const call = inspectInvocation(node, syntax, branch.flow, piped, input, state, describe);

		for (const child of node.namedChildren) yield* embedded(child, branch, depth + 1);
		for (const target of syntax.redirects) redirect(target, branch.flow);
		children: for (const mode of ["expression", "child", "static-child"] as const) for (const code of call.scripts[mode]) {
			if (!queueScript(node, code, branch.flow, mode)) break children;
		}
		const completed: Flow[] = [];
		for (const body of call.bodies) {
			const normal = yield* invoke(body, call.args, call.variants, branch, depth, syntax.operator === ".");
			if (normal) completed.push(normal);
		}
		// 默认别名可能优先于本地函数，调用者的路径也可能继续。
		branch.flow = merge(branch.flow, ...completed);
		call.applyEffects(branch.flow);
		return { commands: call.commands, output: call.output };
	}

	function guard(depth: number) { check(); if (depth > 96) throw new IncompletePowerShellAnalysis(); }
	function* embedded(node: SyntaxNode, branch: Branch, depth: number): Evaluation<void> {
		guard(depth);
		if (/^(?:pre|post)_(?:increment|decrement)_expression$/u.test(node.type)) invalidate(branch.flow);
		if (node.type === "script_block_expression") {
			const normal = yield* callbacks(branch.flow, child => visitChildren(node, child, depth));
			if (normal) branch.flow = normal;
			return;
		}
		if (node.type === "pipeline" && unwrap(node).type === "script_block_expression") {
			yield* embedded(unwrap(node), branch, depth + 1); return;
		}
		if (["command", "pipeline", "statement_list", "invokation_expression", "stop_parsing", "verbatim_command_argument"].includes(node.type)) {
			yield* visit(node, branch, depth + 1); return;
		}
		for (const child of node.namedChildren) yield* embedded(child, branch, depth + 1);
	}

	function* conditional(node: SyntaxNode, branch: Branch, depth: number): Execution {
		const elseif = node.childForFieldName("elseif_clauses");
		const completed: Flow[] = [];
		branch.flow.independent = false;
		for (const clause of [node, ...elseif?.namedChildren.filter(n => n.type === "elseif_clause") ?? []]) {
			const condition = clause.childForFieldName("condition"), body = statementBlock(clause);
			if (!condition) throw new Error("Missing PowerShell condition field.");
			const selected = conditionValue(condition, branch.flow, env);
			if (selected === false) continue;
			if (completed.length >= CHOICE_LIMIT) throw new IncompletePowerShellAnalysis();
			if (selected === undefined) { yield* visit(condition, branch, depth + 1); yield ["error", branch.flow]; }
			const taken = selected === true ? branch : { ...branch, flow: fork(branch.flow) };
			const normal = yield* visit(body, taken, depth + 1);
			if (normal) completed.push(normal);
			if (selected === true) return finish();
		}
		const otherwise = node.childForFieldName("else_clause");
		const last = otherwise ? yield* visit(otherwise, branch, depth + 1) : branch.flow;
		if (last) completed.push(last);
		return finish();

		function finish(): Flow | undefined {
			const [first, ...rest] = completed;
			if (!first) return;
			branch.flow = merge(first, ...rest);
			return branch.flow;
		}
	}

	// 空数组表示正常结束但没有命令，undefined 表示没有正常出口。
	function* pipeline(node: SyntaxNode, branch: Branch, depth: number): Evaluation<ShellArgv[] | undefined> {
		guard(depth);
		const [first, ...tail] = node.namedChildren.filter(n => n.type !== "pipeline_chain_tail" && n.type !== "comment");
		if (!first) throw new Error("Missing PowerShell pipeline head.");
		if (first.type === "assignment_expression") return (yield* assignment(first, branch, depth + 1)) && [];
		const head = yield* pipelineChain(first, branch, depth + 1);
		if (!head) return;
		for (const part of tail) {
			const taken = { ...branch, flow: fork(branch.flow) };
			if (yield* pipelineChain(part, taken, depth + 1)) branch.flow = merge(branch.flow, taken.flow);
		}
		return head;
	}

	function* inspectMethod(expr: SyntaxNode, branch: Branch, depth: number): Evaluation<CommandResult | undefined> {
		while (expr.type === "parenthesized_expression" && expr.childCount === 3 && expr.firstNamedChild) {
			guard(++depth); expr = unwrap(expr.firstNamedChild);
		}
		if (expr.type !== "invokation_expression") return;
		const call = member(expr, branch.flow);
		if (call?.kind === "create") {
			const commands: ShellArgv[] = [["mktemp"]];
			const directory = temporaryFileDirectory(branch.flow, env);
			if (directory) pushUnit(state, { action: "write_file", target: temporaryFileTarget(directory), commands, directories: [], remember: false,
				...(!input.depth && input.code === state.display && { source: expr.text }) });
			else pushUnit(state, { action: "execute", target: { kind: "command", value: expr.text }, commands, directories: [], remember: false,
				analysisFact: "shell.run-opaque-input", analysisNote: describe("Unresolved temporary directory", expr.startIndex, expr.endIndex) });
			yield ["error", branch.flow];
			return { commands, output: { type: call.type, values: [undefined], ...(directory && { tempFileDirectory: directory }) } };
		}
		if (call?.kind === "read") {
			const commands = fileReadCommands(call.operand, call.type === "string", branch.flow, env, processCwd);
			pushUnit(state, { action: "execute", target: { kind: "command", value: expr.text }, commands, directories: [], remember: false });
			if (branch.flow.uncertain === "bindings") opaque(expr, "Uncertain method binding");
			yield* embedded(call.operand, branch, depth + 1);
			yield ["error", branch.flow];
			return { commands, output: { type: call.type, values: [undefined] } };
		}
		const mutation = call?.kind === "mutation" && temporaryFileMutation(call, expr.text, branch.flow, env, dataType);
		if (mutation) {
			pushUnit(state, { ...mutation, directories: [], remember: false, ...(!input.depth && { effect_scope: "temporary" }),
				...(!input.depth && input.code === state.display && { source: expr.text }) });
			for (const arg of call.args) yield* embedded(arg, branch, depth + 1);
			yield ["error", branch.flow];
			return { commands: mutation.commands, output: undefined };
		}
		if (call?.kind !== "data") { opaque(expr, "Uninspected method call"); invalidate(branch.flow); }
		yield ["error", branch.flow];
		for (const child of expr.namedChildren) yield* embedded(child, branch, depth + 1);
		return { commands: [], output: call?.type ? { type: call.type, values: [undefined] } : undefined };
	}

	function* pipelineChain(node: SyntaxNode, branch: Branch, depth: number): Evaluation<ShellArgv[] | undefined> {
		guard(depth);
		const stages: ShellArgv[][] = [];
		for (const child of node.namedChildren) {
			if (child.type === "comment") continue;
			if (child.type === "command") {
				const result: CommandResult = yield* command(child, branch, depth + 1, stages.length > 0);
				stages.push(result.commands);
			} else {
				const expr = unwrap(child);
				const group = expr.type === "parenthesized_expression" ? expr.firstNamedChild : null;
				const method = yield* inspectMethod(expr, branch, depth);
				if (method) stages.push(method.commands);
				else if (group?.type === "pipeline") {
					const commands = yield* pipeline(group, branch, depth + 1);
					if (!commands) return;
					stages.push(commands);
				} else {
					if (!(yield* visit(child, branch, depth + 1))) return;
					if (child.type !== "redirections" && child.type !== "verbatim_command_argument") stages.push([]);
				}
			}
		}
		if (stages.length > 1) pipelines.push({ stages, unit: { action: "execute", target: { kind: "command", value: source.slice(node.startIndex, node.endIndex).trim() }, remember: false } });
		return stages.at(-1);
	}

	function* assignment(node: SyntaxNode, branch: Branch, depth: number): Execution {
		const children = node.namedChildren;
		const left = children.find(n => n.type === "left_assignment_expression");
		const op = children.find(n => n.type === "assignement_operator");
		const [value, tail] = node.childrenForFieldName("value");
		const right = value?.type === "label" ? tail : value;
		if (!left || !op || !right) throw new Error("Missing PowerShell assignment operand or operator.");
		const target = unwrap(left);
		const isVariable = target.type === "variable", compound = op.text !== "=";
		const lhsType = compound && isVariable ? variableType(target.text, branch.flow) : "unknown";
		if (compound) {
			if (!isVariable) invalidate(branch.flow);
			if (lhsType === "unknown") yield ["error", branch.flow];
			if (!isVariable) yield* embedded(left, branch, depth + 1);
		}

		let binding: Binding | undefined;
		if (tail?.type === "background_operator") {
			queueScript(right, right.text, branch.flow, "static-child");
		} else if (!isVariable) {
			if (!(yield* visit(right, branch, depth + 1))) return;
		} else {
			const rhs = unwrap(right);
			const result = rhs.type === "command" ? yield* command(rhs, branch, depth + 1, false) : yield* inspectMethod(rhs, branch, depth);
			if (result) binding = result.output;
			else {
				binding = scalar(rhs, branch.flow, env);
				const type = (!binding || binding.type === "unknown") && dataType(rhs, branch.flow);
				if (!binding && !(yield* visit(right, branch, depth + 1))) return;
				if (type) binding = { values: binding?.values ?? [undefined], type };
			}
		}
		if (!isVariable) invalidate(branch.flow);
		yield ["error", branch.flow];
		if (isVariable) applyAssignment(branch.flow, target.text, op.text, lhsType, binding ?? { values: [undefined], type: "unknown" });
		else if (!compound) yield* embedded(left, branch, depth + 1);
		return branch.flow;
	}

	function* visit(node: SyntaxNode, branch: Branch, depth: number): Execution {
		guard(depth);
		const { flow } = branch;
		const expression = unwrap(node);
		if (staticPowerShellWord(expression) !== undefined) return flow;
		if (expression.type === "command") { yield* command(expression, branch, depth + 1, false); return branch.flow; }
		if (expression.type === "assignment_expression") return yield* assignment(expression, branch, depth);
		if (expression.type === "sub_expression" || expression.type === "array_expression") return yield* visitChildren(expression, branch, depth);
		switch (node.type) {
			case "function_statement": yield ["error", flow]; declareFunction(node, flow.functions, !flow.uncertain); return flow;
			case "try_statement":
				flow.independent = false;
				return yield* tryStatement(node, branch, (block, child) => visit(block, child, depth + 1));
			case "script_block_expression": case "comment": case "empty_statement": case "pipeline_chain_tail": return flow;
			case "param_block":
				if (!active.size) { invalidate(flow); yield* embedded(node, branch, depth + 1); }
				return branch.flow;
			case "if_statement": return yield* conditional(node, branch, depth);
			case "flow_control_statement": {
				const keyword = node.firstChild?.type;
				if (keyword === "break" || keyword === "continue") {
					if (branch.inLoop && !node.namedChildCount) { yield [keyword, flow]; return; }
					yield ["loopJump", flow];
				}
				if (keyword === "return" || keyword === "throw") {
					for (const child of node.namedChildren) yield* visit(child, branch, depth + 1);
					yield [keyword === "throw" ? "error" : "return", branch.flow]; return;
				}
				if (keyword !== "exit") break;
				const argument = node.firstNamedChild;
				const value = argument ? staticPowerShellWord(unwrap(argument)) : undefined;
				if (argument && value === undefined) yield* visit(argument, branch, depth + 1);
				const commands: ShellArgv[] = argument ? wordValues({ expression: argument, value }, branch.flow, env)
					.map(v => ["exit", v ?? { source: argument.text, unresolved: true }]) : [["exit"]];
				pushUnit(state, { action: "execute", target: { kind: "command", value: node.text }, commands, directories: [], remember: false });
				yield ["exit", branch.flow];
				// 参数求值可能失败，保留异常和继续执行的路径，不推断退出码类型。
				if (argument && value === undefined) { yield ["error", branch.flow]; return branch.flow; }
				return;
			}
			case "foreach_statement": {
				const [v, seq, body] = node.namedChildren, key = v && variable(v.text, flow);
				const items = seq && loopValues(seq, flow, env);
				if (!key || !items || !body) break;
				flow.independent = false;
				return yield* forEach(key, items, branch, iteration => visit(body, iteration, depth + 1));
			}
			case "pipeline": return (yield* pipeline(node, branch, depth)) && branch.flow;
			case "pipeline_chain": return (yield* pipelineChain(node, branch, depth)) && branch.flow;
			case "redirection": {
				yield ["error", flow]; yield* embedded(node, branch, depth + 1);
				const target = powerShellRedirect(node); if (target) redirect(target, branch.flow);
				return branch.flow;
			}
			case "program": case "statement_list": case "statement_block": case "else_clause": case "script_block_body": case "script_block": case "redirections":
				return yield* visitChildren(node, branch, depth);
			case "invokation_expression": yield* inspectMethod(node, branch, depth); return branch.flow;
			case "verbatim_command_argument": case "stop_parsing": opaque(node, "Verbatim command input"); break;
		}
		if (["foreach_statement", "for_statement", "while_statement", "do_statement", "switch_statement"].includes(node.type)) {
			invalidate(flow);
			const nested = { flow, inLoop: false };
			collectFunctions(node.namedChildren, flow.functions, check);
			const before = fork(flow);
			for (const child of node.namedChildren) yield* visit(child, nested, depth + 1);
			branch.flow = merge(before, nested.flow); return branch.flow;
		}
		// 求值可能失败，但未知值不是审批事实。继续检查表达式里的调用。
		yield ["error", flow];
		for (const child of node.namedChildren) yield* embedded(child, branch, depth + 1);
		return branch.flow;
	}
	for (const _ of visit(tree.root, { flow: input.flow, inLoop: false }, 0)) { /* 顶层出口没有后继。 */ }
}
