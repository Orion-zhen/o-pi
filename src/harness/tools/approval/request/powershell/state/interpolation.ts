import type { SyntaxNode } from "../../../../../platform/syntax-tree/types.ts";
import type { NumericFileName } from "../../../types.ts";
import { automaticValue, choices, guidDirectoryPrefix, lookup, variable, type Binding, type Environment, type Flow, type Scalar } from "./flow.ts";
import { CHOICE_LIMIT, IncompletePowerShellAnalysis, relativeFileSuffix, unknownFileDirectory } from "./locations.ts";

export const MAX_STRING_LENGTH = 65536;
type Part = string | { token: string } | { value: Binding; id: number };

/** 一次无副作用的插值只读取每个变量一次。不同位置沿用同一个候选。 */
function interpolate(parts: Part[], flow: Flow, env: Environment): Binding {
	const slots = new Map<string | number, Scalar[]>();
	let type: Binding["type"] = "string";
	const pieces = parts.map(part => {
		if (typeof part === "string") return part;
		if ("value" in part) { slots.set(part.id, part.value.values); return { id: part.id }; }
		const key = variable(part.token, flow);
		const id = key ? `${key.scope}:${key.name}` : part.token.toLowerCase();
		if (!slots.has(id)) {
			const binding = key ? lookup(key, flow, env, true) : automaticValue(part.token);
			const values = /^\$(?:pwd|\{pwd\})$/iu.test(part.token)
				? choices(flow.positions.map(([cwd]) => typeof cwd === "string" ? env.site.pathApi.normalize(cwd) : undefined))
				: binding?.values ?? [undefined];
			if (values.includes(undefined) && (!binding || binding.type === "unknown")) type = "unknown";
			slots.set(id, values);
		}
		return { id };
	});
	let rows = [new Map<string | number, Scalar>()];
	for (const [id, values] of slots) {
		if (rows.length * values.length > CHOICE_LIMIT) return { type, values: [undefined] };
		if (values.length === 1) for (const row of rows) row.set(id, values[0]);
		else rows = rows.flatMap(row => values.map(v => new Map(row).set(id, v)));
	}
	return { type, values: choices(rows.map(row => {
		let result = "";
		for (const part of pieces) {
			const s = typeof part === "string" ? part : row.get(part.id);
			if (s === undefined) return;
			if (s.length + result.length > MAX_STRING_LENGTH) throw new IncompletePowerShellAnalysis();
			result += s;
		}
		return result;
	})) };
}

function bareParts(text: string): Part[] | undefined {
	if (!text.includes("$") || !/^[\p{L}\p{N}./_\\-]/u.test(text) && !/^\$(?:env:)?[a-z_]\w*(?:\/[\w.-]+)+$/iu.test(text)) return;
	const pieces: Part[] = [];
	const token = /[\p{L}\p{N}_.:/\\*?@%+=-]+|\$(?:\{(?:env:)?[a-z_]\w*\}|(?:env:)?[a-z_]\w*(?=$|[/\\.$-]))/iuy;
	while (token.lastIndex < text.length) {
		const part = token.exec(text)?.[0];
		if (!part) return;
		pieces.push(part.startsWith("$") ? { token: part } : part);
	}
	return pieces;
}

function stringParts(node: SyntaxNode, evaluate?: (expr: SyntaxNode) => Binding | undefined): Part[] | undefined {
	const text = node.text;
	if (node.type === "generic_token") return bareParts(text);
	let pos = 1, end = text.length - 1;
	if (node.type === "verbatim_here_string_characters" || node.type === "expandable_here_string_literal") {
		const body = /^@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n\1@$/u.exec(text)?.[2];
		if (body === undefined || /\r(?!\n)|^[\u2018-\u201e]@/mu.test(text)) return;
		if (node.type === "verbatim_here_string_characters") return [body];
		if (body.includes("`")) return;
		pos = text.indexOf("\n") + 1; end = pos + body.length;
	} else if (node.type !== "expandable_string_literal" || !/^"(?:`"|[^"`\u2018-\u201e])*"$/su.test(text)) return;
	const parts: Part[] = [];
	for (const child of node.namedChildren) {
		const token = child.text.trimStart();
		const literal = text.slice(pos, child.endIndex - node.startIndex - token.length);
		if (literal.includes("$")) return;
		parts.push(literal.replaceAll('`"', '"'));
		if (child.type === "variable" || child.type === "braced_variable") parts.push({ token });
		else if (child.type === "sub_expression") {
			const statements = child.childForFieldName("statements"), expr = statements?.firstNamedChild;
			const value = expr && statements?.namedChildCount === 1 && evaluate?.(expr);
			if (!value || value.type !== "string" && value.values.includes(undefined)) return;
			parts.push({ value, id: child.id });
		} else return;
		pos = child.endIndex - node.startIndex;
	}
	const suffix = text.slice(pos, end);
	if (!suffix.includes("$")) return [...parts, suffix.replaceAll('`"', '"')];
}

export function expandedString(node: SyntaxNode, flow: Flow, env: Environment, evaluate: (expr: SyntaxNode) => Binding | undefined): Binding | undefined {
	const parts = stringParts(node, evaluate);
	if (!parts) return;
	if (node.type === "verbatim_here_string_characters" && typeof parts[0] === "string") return { type: "string", values: [parts[0]] };
	return interpolate(parts, flow, env);
}

export function directoryVariableSuffix(node: SyntaxNode, flow: Flow): string | undefined {
	if (node.type !== "expandable_string_literal" && node.type !== "generic_token") return;
	const parts = stringParts(node);
	if (parts?.[0] === "") parts.shift();
	if (parts?.length !== 2) return;
	const [dir, tail] = parts;
	if (!dir || typeof dir === "string" || !("token" in dir) || typeof tail !== "string" || !/^[/\\]/u.test(tail)) return;
	if (/^\$(?:pwd|\{pwd\})$/iu.test(dir.token)) {
		if (flow.positions.some(([cwd]) => cwd === undefined) || !flow.positions.some(([cwd]) => cwd === unknownFileDirectory)) return;
	} else if (guidDirectoryPrefix(dir.token, flow) === undefined) return;
	return relativeFileSuffix(tail.slice(1));
}

// 只展开目录部分。PID 不进入普通变量值、命令参数或精确路径。
export function pidRedirectName(node: SyntaxNode, flow: Flow, env: Environment): { paths: Scalar[]; numericName: NumericFileName } | undefined {
	const pid = /^\$(?:pid|\{pid\})$/iu;
	if (node.type === "variable" && pid.test(node.text)) return { paths: ["<number>"], numericName: { prefix: "", suffix: "" } };
	if (node.type !== "expandable_string_literal" && node.type !== "generic_token") return;
	if (!/\$(?:pid\b|\{pid\})/iu.test(node.text)) return;
	const parts = stringParts(node);
	if (!parts) return;
	const last = parts.pop();
	const suffix = typeof last === "string" ? last : "";
	const field = typeof last === "string" ? parts.pop() : last;
	if (!field || typeof field === "string" || !("token" in field) || !pid.test(field.token)) return;
	const head = parts.pop() ?? "";
	if (typeof head !== "string") return;
	const split = Math.max(head.lastIndexOf("/"), head.lastIndexOf("\\")) + 1;
	if (!split && parts.length) return;
	const prefix = head.slice(split);
	if (![prefix, suffix].every(s => /^[\p{L}\p{M}\p{N}_. @%+=,-]*$/u.test(s)) || /[ .]$/u.test(suffix)) return;
	const paths = interpolate([...parts, `${head}<number>${suffix}`], flow, env).values;
	return { paths, numericName: { prefix, suffix } };
}
