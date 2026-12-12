import { fail, type ToolOutcome } from "../shared/result.ts";

export type FindTermType = "fuzzy" | "exact" | "boundary" | "prefix" | "suffix" | "equal";

export interface FindQueryTerm {
	readonly text: string;
	readonly type: FindTermType;
	readonly inverse: boolean;
	readonly caseSensitive: boolean;
}

export interface FindQueryPlan {
	readonly query: string;
	/** 外层为 AND，内层为 OR。 */
	readonly groups: readonly (readonly FindQueryTerm[])[];
}

interface QueryChar {
	value: string;
	escaped: boolean;
}

/** 解析 fzf extended-search query；普通 term 为 fuzzy，空格 AND，独立 | 连接 OR。 */
export function createFindQueryPlan(input: string): ToolOutcome<FindQueryPlan> {
	const query = input.trim();
	if (query.length === 0) return fail("INVALID_OPERATION", "query must not be empty.");
	if (input.includes("\0") || /[\r\n]/u.test(input)) {
		return fail("INVALID_OPERATION", "query must not contain NUL, CR, or LF.");
	}
	const groups: FindQueryTerm[][] = [];
	let alternative: FindQueryTerm[] | undefined;
	for (const token of tokenize(query)) {
		if (token.length === 1 && operator(token[0]) === "|") {
			const previous = groups.at(-1);
			if (alternative || !previous) return fail("INVALID_OPERATION", "query contains a misplaced OR operator.");
			alternative = previous;
			continue;
		}
		const term = parseTerm(token);
		if (term === undefined) return fail("INVALID_OPERATION", "query contains an empty search term.");
		if (alternative) alternative.push(term);
		else groups.push([term]);
		alternative = undefined;
	}
	if (alternative) return fail("INVALID_OPERATION", "query must not end with an OR operator.");
	return { query, groups };
}

function* tokenize(input: string): Generator<QueryChar[]> {
	let token: QueryChar[] = [];
	let escaped = false;
	for (const value of input) {
		if (!escaped && value === "\\") {
			escaped = true;
		} else if (!escaped && /\s/u.test(value)) {
			if (token.length > 0) yield token;
			token = [];
		} else {
			token.push({ value, escaped });
			escaped = false;
		}
	}
	if (escaped) token.push({ value: "\\", escaped: false });
	if (token.length > 0) yield token;
}

function operator(char: QueryChar | undefined): string | undefined {
	return char?.escaped ? undefined : char?.value;
}

function parseTerm(token: readonly QueryChar[]): FindQueryTerm | undefined {
	const inverse = operator(token[0]) === "!";
	let start = inverse ? 1 : 0;
	let end = token.length;
	const first = operator(token[start]);
	const last = operator(token.at(-1));
	let type: FindTermType = inverse ? "exact" : "fuzzy";
	if (first === "^") {
		type = last === "$" ? "equal" : "prefix";
		start++;
		if (last === "$") end--;
	} else if (last === "$") {
		type = "suffix";
		end--;
	} else if (first === "'") {
		start++;
		if (!inverse && last === "'" && start < end) {
			type = "boundary";
			end--;
		} else {
			type = inverse ? "fuzzy" : "exact";
		}
	}
	if (start >= end) return undefined;
	const text = token.slice(start, end).map(char => char.value).join("");
	return { text, type, inverse, caseSensitive: text !== text.toLocaleLowerCase() };
}
