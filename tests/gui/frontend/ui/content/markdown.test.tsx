import { expect, it } from "vitest";
import { MarkdownText, StreamingText } from "@/ui/content/markdown.tsx";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture();
const prefix = "\x1b[31m第一段\x1b[0m";
const literal = "![外部图片](https://example.com/image.png)";

it("普通与历史 Markdown 去除 ANSI 后按原文位置保留外部图片标记", async () => {
	const text = `${prefix} ${literal}`;
	await render(<><MarkdownText text={text} /><StreamingText text={text} active={false} /></>);
	expect([...document.querySelectorAll("p")].map(p => p.textContent)).toEqual([`第一段 ${literal}`, `第一段 ${literal}`]);
	expect(document.querySelector(".text-reveal")).toBeNull();
});

it("流式正文去除 ANSI 后只揭示追加内容，完成后保留排版和外部图片原文", async () => {
	await render(<StreamingText text={prefix} active />);
	const text = `${prefix}\n\n**第二段** ${literal}`;
	await render(<StreamingText text={text} active />);
	const added = document.querySelector("strong");
	expect(added?.querySelector(".text-reveal")?.textContent).toBe("第二段");
	expect(added?.parentElement?.textContent).toBe(`第二段 ${literal}`);
	await render(<StreamingText text={text} active={false} />);
	expect([...document.querySelectorAll("p")].map(p => p.textContent)).toEqual(["第一段", `第二段 ${literal}`]);
	expect(document.querySelector("strong")?.textContent).toBe("第二段");
	expect(document.querySelector(".text-reveal")).toBeNull();
});
