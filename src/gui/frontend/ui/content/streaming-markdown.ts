import type { Nodes, Root } from "mdast";
import type { Plugin } from "unified";

// 保留分隔空行，尾部首个块的缩进、列号和整篇解析相同。
function splitPoint({ children }: Root, text: string) {
	for (let index = children.length - 1; index > 0; index--) {
		const previous = children[index - 1];
		const position = previous?.position;
		const start = children[index]?.position?.start;
		if (!previous || !position || !start) continue;
		const { end } = position;
		if (end.offset === undefined || start.line <= end.line + 1) continue;
		// 列表和缩进代码的续行规则会影响空行后的解析。
		if (previous.type === "list" || previous.type === "code" && !/^[`~]/.test(text.slice(position.start.offset, end.offset))) continue;
		if (text[end.offset] === "\n" || text[end.offset] === "\r") return { index, offset: end.offset, lines: end.line - 1 };
	}
}

function restorePositions(node: Nodes, offset: number, lines: number) {
	if (node.position) {
		const { start, end } = node.position;
		for (const point of node.type === "root" ? [end] : [start, end]) {
			point.line += lines;
			if (point.offset !== undefined) point.offset += offset;
		}
	}
	if ("children" in node) for (const child of node.children) restorePositions(child, offset, lines);
}

// 每个流式消息独占一份缓存。仍交给同一套 remark 插件解析尾部并转换整棵树。
export function streamingMarkdown(): Plugin {
	let previous: { text: string; tree: Root } | undefined;
	return function () {
		const parse = this.parser;
		if (!parse) return;
		this.parser = (text, file) => {
			// 链接与脚注定义可回溯修改前文，开头的 BOM 也会改变源码偏移。
			if (text.includes("]:") || text.startsWith("\uFEFF")) {
				previous = undefined;
				return parse(text, file);
			}
			const split = previous && text.startsWith(previous.text) && splitPoint(previous.tree, text);
			const tree = parse(split ? text.slice(split.offset) : text, file) as Root;
			if (split && previous) {
				restorePositions(tree, split.offset, split.lines);
				tree.children = previous.tree.children.slice(0, split.index).concat(tree.children);
			}
			previous = { text, tree };
			return tree;
		};
	};
}
