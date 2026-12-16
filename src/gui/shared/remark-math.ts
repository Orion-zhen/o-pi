import type { Extension as FromMarkdownExtension } from "mdast-util-from-markdown";
import type { Code, Construct, Extension, State, Tokenizer } from "micromark-util-types";
import type { Processor } from "unified";
import type {} from "remark-parse";

const environments = [
	"equation", "equation*", "align", "align*", "alignat", "alignat*", "aligned", "alignedat",
	"gather", "gather*", "gathered", "multline", "multline*", "split", "displaymath", "math",
	"matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix", "cases",
];
const openings = ["\\(", "\\[", ...environments.map((name) => `\\begin{${name}}`)];

declare module "micromark-util-types" {
	interface Token {
		guiMath?: { flow: boolean; display: boolean; complete: boolean; source: string; value: string };
	}
	interface TokenTypeMap {
		guiMath: "guiMath";
		guiMathData: "guiMathData";
	}
}

function character(code: number): string {
	return code === -5 || code === -4 || code === -3 ? "\n" : code < 0 ? "\t" : String.fromCharCode(code);
}

const digit = (code: Code) => code !== null && code >= 48 && code <= 57;
const space = (code: Code) => code === 32 || code === -1 || code === -2;

const nonLazyContinuation: Construct = {
	partial: true,
	tokenize(effects, ok, nok) {
		return (code) => {
			effects.enter("lineEnding");
			effects.consume(code);
			effects.exit("lineEnding");
			return (next) => this.parser.lazy[this.now().line] ? nok(next) : ok(next);
		};
	},
};

function mathTokenizer(flow: boolean): Tokenizer {
	return function (effects, ok, nok) {
		const { previous, interrupt, sliceSerialize } = this;
		let opening = "", close = "", marker = "";
		let nested = 0;
		let dataOpen = false;
		let escaped = false;

		return code => {
			if (code === 36 && (previous === 36 || digit(previous))) return nok(code);
			effects.enter("guiMath");
			effects.enter("guiMathData");
			dataOpen = true;
			return open(code);
		};

		function open(code: Code): State | undefined {
			if (code === null) return nok(code);
			opening += character(code);
			effects.consume(code);
			if (opening === "$") return next => {
				if (next === 36) return open(next);
				if (flow || next === null || /\s/.test(character(next))) return nok(next);
				close = "$";
				return body(next);
			};
			if (opening === "$$") close = opening;
			else if (opening === "\\(") {
				if (flow) return nok;
				close = "\\)";
			} else if (opening === "\\[") close = "\\]";
			else if (openings.includes(opening)) close = opening.replace("\\begin", "\\end");
			else return openings.some(candidate => candidate.startsWith(opening)) ? open : nok;
			return flow && interrupt ? ok : body;
		}

		function body(code: Code): State | undefined {
			if (code === null) return finish(code);
			const char = character(code);
			if (char === "\n") {
				if (opening === "$") return finish(code);
				return flow ? effects.check(nonLazyContinuation, newline, finish)(code) : newline(code);
			}
			if (!dataOpen) effects.enter("guiMathData");
			dataOpen = true;
			effects.consume(code);
			// 环境的起止标记都从未转义的反斜线开始，按同名环境的嵌套深度配对。
			if (marker && (char === close[marker.length] || char === opening[marker.length])) marker += char;
			else marker = !escaped && char === close[0] ? char : "";
			escaped = char === "\\" && !escaped;
			if (marker === close) {
				if (!nested) return next => finish(next, true);
				nested--;
				marker = "";
			} else if (marker === opening && opening.startsWith("\\begin")) {
				nested++;
				marker = "";
			}
			return body;
		}

		function newline(code: Code): State {
			if (dataOpen) effects.exit("guiMathData");
			effects.enter("lineEnding");
			effects.consume(code);
			effects.exit("lineEnding");
			dataOpen = escaped = false;
			marker = "";
			return body;
		}

		function finish(code: Code, closed = false): State | undefined {
			if (dataOpen) effects.exit("guiMathData");
			const token = effects.exit("guiMath");
			const source = sliceSerialize(token);
			const tex = source.slice(opening.length, closed ? -close.length : undefined);
			const complete = closed && Boolean(tex.trim());
			if (closed && opening.startsWith("$") && (!complete || code === 36)) return nok(code);
			if (opening === "$" && (closed ? /\s$/.test(tex) || digit(code) : /^\d/.test(tex))) return nok(code);
			const display = opening !== "$" && opening !== "\\(";
			const value = complete && !opening.startsWith("\\begin") ? tex : source;
			token.guiMath = { flow, display, complete, source, value };
			if (!flow) return ok(code);
			if (space(code)) effects.enter("whitespace");
			return trailing(code);
		}

		function trailing(code: Code): State | undefined {
			if (space(code)) {
				effects.consume(code);
				return next => {
					if (!space(next)) effects.exit("whitespace");
					return trailing(next);
				};
			}
			return code === null || character(code) === "\n" ? ok(code) : nok(code);
		}
	};
}

const text = { tokenize: mathTokenizer(false) };
const flow = { tokenize: mathTokenizer(true), concrete: true };
const syntax: Extension = { text: { 36: text, 92: text }, flow: { 36: flow, 92: flow } };
const fromMarkdown: FromMarkdownExtension = {
	enter: {
		guiMath(token) {
			if (!token.guiMath) throw new Error("公式标记缺少解析结果");
			const { flow, display, complete, source, value } = token.guiMath;
			if (flow) this.enter({ type: "paragraph", children: [] }, token);
			this.enter({
				type: "inlineCode", value,
				data: {
					hName: "span",
					hProperties: complete ? { dataMathSource: source, dataMathTex: value, dataMathDisplay: display }
						: { className: display ? ["math-formula", "math-display"] : ["math-formula"] },
					hChildren: [{ type: "text", value }],
				},
			}, token);
		},
	},
	exit: {
		guiMath(token) {
			this.exit(token);
			if (token.guiMath?.flow) this.exit(token);
		},
	},
};

export function remarkMath(this: Processor): void {
	const data = this.data();
	(data.micromarkExtensions ??= []).push(syntax);
	(data.fromMarkdownExtensions ??= []).push(fromMarkdown);
}
