import { staticPowerShellWord } from "../../../../../platform/syntax-tree/powershell.ts";
import type { SyntaxNode, SyntaxTreeDocument } from "../../../../../platform/syntax-tree/types.ts";
import { signatures, typeAliases, type DataType } from "./signatures.ts";
import { variableType, type Flow, type ValueType } from "../state/flow.ts";
import { IncompletePowerShellAnalysis } from "../state/locations.ts";
import { quotedString, unwrap } from "../state/values.ts";

interface Overload { operands: string[]; result: DataType }
const members = new Map<string, Overload[]>();
for (const [target, operands, result, names] of signatures) {
	const signature = { operands: operands === "" ? [] : operands.split(","), result };
	for (const name of names.split(" ")) {
		const key = target + name, group = members.get(key);
		if (group) group.push(signature); else members.set(key, [signature]);
	}
}

function typeName(node: SyntaxNode, localTypes: ReadonlySet<string>): string | undefined {
	if (node.type !== "type_literal") return;
	const name = node.text.slice(1, -1).toLowerCase();
	if (!localTypes.has(name)) return name.startsWith("system.") ? name.slice(7) : typeAliases.get(name) ?? name;
}

function fixedMember(node: SyntaxNode): string | undefined {
	const child = node.firstNamedChild;
	if (node.type !== "member_name" || !child || node.namedChildCount !== 1) return;
	return (child.type === "simple_name" ? child.text : staticPowerShellWord(unwrap(child)))?.toLowerCase();
}

function versionTableField(receiver: SyntaxNode, name: string, flow: Flow): ValueType | undefined {
	if (flow.uncertain || receiver.type !== "variable" && receiver.type !== "braced_variable" || !/^\$(?:psversiontable|\{psversiontable\})$/iu.test(receiver.text)) return;
	if (name === "psversion") return "psversion";
	if (["buildversion", "clrversion", "serializationversion", "psremotingprotocolversion", "wsmanstackversion"].includes(name)) return "version";
	if (["psedition", "gitcommitid", "os", "platform"].includes(name)) return "string";
}

const elementTypes: Partial<Record<ValueType, DataType>> = { bytes: "number", numbers: "number", chars: "char", strings: "string", string: "char" };

function resultType(key: string, inputs: string[]): DataType | undefined {
	return members.get(key)?.find(({ operands }) => operands.length === inputs.length &&
		operands.every((p, i) => p === inputs[i] || p === "*" && inputs[i] !== "@"))?.result;
}

export type FileMutation = { kind: "mutation"; name: "writealltext" | "appendalltext" | "writeallbytes" | "delete"; args: SyntaxNode[]; type?: never };
type Member =
	| { kind: "data"; type?: ValueType }
	| { kind: "create"; type: "string" }
	| { kind: "read"; type: "string" | "strings"; operand: SyntaxNode }
	| FileMutation;

export function dataTypes(tree: SyntaxTreeDocument) {
	// 本地类型在解析期绑定，但不影响无关的内置类型、变量值或路径。
	const local = new Set(tree.root.descendantsOfType(["class_statement", "enum_statement"]).flatMap(n =>
		n.namedChildren.filter(c => c.type === "simple_name").map(c => c.text.toLowerCase())));
	return { dataType: (expression: SyntaxNode, flow: Flow) => dataType(expression, flow, tree.check, local, 0),
		member: (node: SyntaxNode, flow: Flow) => resolveMember(node, flow, local, child => dataType(child, flow, tree.check, local, 1)) };
}

/** 只推断类型。调用方仍须检查文件读取、接收方、实参和异常路径。 */
function dataType(expression: SyntaxNode, flow: Flow, check: () => void, local: ReadonlySet<string>, depth: number): ValueType | undefined {
	if (flow.uncertain === "bindings") return;
	check(); if (depth > 32) throw new IncompletePowerShellAnalysis();
	const node = unwrap(expression);
	const infer = (child: SyntaxNode) => dataType(child, flow, check, local, depth + 1);
	if (quotedString(node)) {
		// 插值中的语句可能在两个参数之间改写变量或类型绑定。
		return node.namedChildren.every(c => c.type === "variable" || c.type === "braced_variable") ? "string" : undefined;
	}
	if (["integer_literal", "real_literal", "decimal_integer_literal"].includes(node.type)) return "number";
	if (node.type === "variable" || node.type === "braced_variable") {
		if (/^\$(?:true|false)$/iu.test(node.text)) return "boolean";
		const type = variableType(node.text, flow);
		return type === "unknown" ? undefined : type;
	}
	if (node.type === "parenthesized_expression" && node.childCount === 3 && node.firstNamedChild) return infer(node.firstNamedChild);
	if (node.type === "expression_with_unary_operator") {
		const child = node.lastNamedChild;
		if (!child) return;
		if (child.type === "cast_expression") return infer(child);
		if (["+", "-"].includes(node.firstChild?.text ?? "") && infer(child) === "number") return "number";
		return;
	}
	if (/^(?:additive|multiplicative)(?:_argument)?_expression$/u.test(node.type)) {
		const [left, op, right] = node.children;
		if (!left || !right || !op) return;
		const type = infer(left);
		if ((type === "number" || type === "string" && op.text === "+") && type === infer(right)) return type;
		return;
	}
	if (node.type === "array_literal_expression") {
		const items = node.namedChildren.map(infer);
		if (items.every(t => t === "number")) return "numbers";
		if (items.every(t => t === "string")) return "strings";
		return;
	}
	if (node.type === "array_expression") {
		const statements = node.childForFieldName("statements"), item = statements?.firstNamedChild;
		const type = item && statements?.namedChildCount === 1 && infer(item);
		if (type === "number" || type === "numbers" || type === "bytes") return "numbers";
		if (type === "string" || type === "strings") return "strings";
		return;
	}
	if (node.type === "cast_expression") {
		const [type, arg] = node.namedChildren, name = type && typeName(type, local);
		const input = arg && infer(arg);
		if (!input || !name) return;
		if (name === "byte[]" && ["number", "numbers", "bytes"].includes(input)) return "bytes";
		if (name === "string[]" && (input === "strings" || input === "string")) return "strings";
		if (["sbyte", "byte", "int16", "uint16", "int32", "uint32", "int64", "uint64", "single", "double", "decimal"].includes(name)) return "number";
		if (name === "text.regularexpressions.regex") return "regex";
		if (name === "boolean" || name === "char" || name === "string" || name === "guid" || name === "datetime" || name === "datetimeoffset" || name === "timespan" || name === "version") return name;
		return;
	}
	if (node.type === "element_access") {
		const [receiver, index] = node.namedChildren;
		if (!receiver || !index) return;
		const key = staticPowerShellWord(unwrap(index));
		if (key !== undefined) {
			const field = versionTableField(receiver, key.toLowerCase(), flow);
			if (field) return field;
		}
		const type = infer(receiver);
		return type && infer(index) === "number" ? elementTypes[type] : undefined;
	}
	if (node.type !== "member_access" && node.type !== "invokation_expression") return;
	return resolveMember(node, flow, local, infer)?.type;
}

function resolveMember(node: SyntaxNode, flow: Flow, local: ReadonlySet<string>, infer: (node: SyntaxNode) => ValueType | undefined): Member | undefined {
	const [receiver, op, member, list] = node.children, name = member && fixedMember(member);
	const call = node.type === "invokation_expression";
	if (!receiver || !name || !op || node.childCount !== (call ? 4 : 3) || call && list?.type !== "argument_list") return;
	const args = list?.childForFieldName("argument_expression_list")?.namedChildren ?? [];
	let target: string;
	let recognized: Member | undefined;
	if (op.text === "::") {
		const owner = typeName(receiver, local);
		if (!owner) return;
		// 即使绑定不确定，也要记录仍可能发生的内置读取。
		const [operand] = args;
		if (owner === "io.file" && operand && args.length === 1 && (name === "readalltext" || name === "readalllines")) {
			return { kind: "read", type: name === "readalltext" ? "string" : "strings", operand };
		}
		if (flow.uncertain === "bindings") return;
		if (call && owner === "io.path" && name === "gettempfilename" && !args.length) return { kind: "create", type: "string" };
		if (call && owner === "io.file" && (name === "writealltext" || name === "appendalltext" || name === "writeallbytes" || name === "delete")) {
			return { kind: "mutation", name, args };
		}
		target = `${owner}::`;
	} else if (op.text === "." && flow.uncertain !== "bindings") {
		const field = !call && versionTableField(receiver, name, flow);
		if (field) return { kind: "data", type: field };
		const type = infer(receiver);
		if (!call && type && elementTypes[type] && name === "length") return { kind: "data", type: "number" };
		if (call && member.firstNamedChild?.type === "simple_name") {
			const value = unwrap(receiver.type === "parenthesized_expression" && receiver.firstNamedChild ? receiver.firstNamedChild : receiver);
			if (quotedString(value) && name !== "where" && name !== "foreach" || type === "guid" && name === "tostring") recognized = { kind: "data" };
		}
		if (!type) return recognized;
		target = `${type}.`;
	} else return;
	const version = target === "psversion.";
	const key = (version ? "version." : target) + name;
	if (!members.has(key)) return recognized;
	const inputs = call ? args.map(infer) : ["@"];
	if (!inputs.every(type => type !== undefined)) return recognized;
	const result = resultType(key, inputs);
	// Windows PowerShell 和 PowerShell 7 的版本值类型不同，只采用共同签名。
	if (result && (!version || resultType("semanticversion." + name, inputs) === result)) return { kind: "data", type: result };
	return recognized;
}
