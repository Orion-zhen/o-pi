import { expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import { markdownPlugins } from "../../../../../src/gui/shared/markdown.ts";
import { streamingMarkdown } from "@/ui/content/streaming-markdown.ts";

it("逐段收到代码、列表和链接定义时，流式解析与完整正文一致", () => {
	const markdown = unified().use(remarkParse).use(markdownPlugins);
	const stream = markdown().use(streamingMarkdown());
	let text = "";
	for (const chunk of ["参考[文档][doc]。\n\n```ts\n", "const a = 1;\n```\n\n1. 第一步\n\n2", ". 第二步", "\n\n[doc]: ./doc.md"]) {
		text += chunk;
		expect(stream.parse(text)).toEqual(markdown.parse(text));
	}
});
