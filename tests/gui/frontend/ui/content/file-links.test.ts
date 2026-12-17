import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { MarkdownText } from "../../../../../src/gui/frontend/ui/content/markdown.tsx";
import { FileLinksContext, fileLinkResolver } from "../../../../../src/gui/frontend/ui/content/file-links.ts";
import { renderWithTooltip } from "../../../helpers/render.ts";

function render(text: string, cwd = "/workspace") {
	const resolve = fileLinkResolver(cwd, "/home/me");
	return renderWithTooltip(createElement(FileLinksContext, { value: { resolve, openFile() {}, renderImage: (path, label, hint) => createElement("img", { src: path, alt: label, title: hint }) } },
		createElement(MarkdownText, { text })));
}

describe("聊天文件链接", () => {
	it("带行号的源码链接和文件 URI 指向工作区内的文件", () => {
		const doc = render("查看 [源文件](src/main.ts:42:3) 和 [本地文件](file:///workspace/README.md#L1)。");
		const links = [...doc.querySelectorAll("a")];
		expect(links.map(link => link.getAttribute("href"))).toEqual(["./src/main.ts", "./README.md"]);
	});

	it("本机上级目录和主目录链接指向工作区外的文件", () => {
		const doc = render("[日志](../server.log) [配置](~/.pi/settings.json)");
		expect([...doc.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["file:///server.log", "file:///home/me/.pi/settings.json"]);
	});

	it("Windows 链接区分工作区路径和其他盘符", () => {
		const resolve = fileLinkResolver("C:\\work", "C:\\Users\\me");
		expect(resolve("c:\\work\\src\\main.ts:42")).toBe("src/main.ts");
		expect(resolve("D:/tmp/test.png")).toBe("D:/tmp/test.png");
		expect(resolve("file:///D:/tmp/test.png")).toBe("D:/tmp/test.png");
	});

	it.each(["ssh://dev/workspace", "wsl://Ubuntu/workspace"])("远程工作区 %s 只允许打开工作区内的文件", cwd => {
		const doc = render("[源码](/workspace/src/main.ts) [外部](/tmp/diagram.png) [上级](../secret.txt) ![图片](sandbox:/tmp/demo.png)", cwd);
		expect([...doc.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["./src/main.ts"]);
		expect(doc.querySelector("img")).toBeNull();
	});

	it("引用式链接和中文空格路径保留标签并正确编码", () => {
		const doc = render("[说明][doc]\n\n[doc]: /workspace/%E5%BC%95%E7%94%A8%20%E7%A9%BA%E6%A0%BC.md");
		expect(doc.querySelector("a")?.textContent).toBe("说明");
		expect(doc.querySelector("a")?.getAttribute("href")).toBe("./%E5%BC%95%E7%94%A8%20%E7%A9%BA%E6%A0%BC.md");
	});

	it("工作区图片交给文件预览，外部图片保留原始 Markdown", () => {
		const doc = render("![图示](./docs/demo.png) ![外部](https://example.com/example.png)");
		expect(doc.querySelectorAll("img")).toHaveLength(1);
		expect(doc.querySelector("img")?.getAttribute("src")).toBe("docs/demo.png");
		expect(doc.querySelector("img")?.getAttribute("alt")).toBe("图示");
		expect(doc.querySelector("p")?.textContent).toContain("![外部](https://example.com/example.png)");
	});

	it("忽略绝对路径前的自定义协议，图片和文件链接共用路径解析规则", () => {
		const doc = render("![末班鲸](sandbox:/tmp/comfyui-images/whale.png) [源码](artifact:/workspace/src/main.ts:42)");
		expect(doc.querySelector("img")?.getAttribute("src")).toBe("/tmp/comfyui-images/whale.png");
		expect(doc.querySelector("a")?.getAttribute("href")).toBe("./src/main.ts");
	});

	it("不把已有协议和非本机盘符当作路径前缀", () => {
		const resolve = fileLinkResolver("/workspace", "/home/me");
		for (const href of ["https:/tmp/demo.png", "javascript:/tmp/demo.png", "data:/tmp/demo.png", "D:/tmp/demo.png"]) {
			expect(resolve(href)).toBeUndefined();
		}
	});

	it("不支持的链接和图片原样显示为纯文本", () => {
		const text = '查看 [**文件**](sandbox:示例.txt) 和 ![动图](sandbox://server/demo.gif "动画对比")。';
		const doc = render(text);
		expect(doc.querySelector("p")?.textContent).toBe(text);
		expect(doc.querySelector("a, img, strong")).toBeNull();
	});

	it("网页、邮件链接继续在外部打开", () => {
		const doc = render("[网站](https://example.com) [邮件](mailto:test@example.com)");
		const links = [...doc.querySelectorAll("a")];
		expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://example.com", "mailto:test@example.com"]);
		for (const link of links) {
			expect(link.getAttribute("target")).toBe("_blank");
			expect(link.getAttribute("rel")).toBe("noreferrer");
		}
	});

	it("不安全协议和无工作区上下文的文件链接保持普通文本", () => {
		const doc = render("[脚本](javascript:alert%281%29) [数字脚本](javascript:42) [数据](data:text/html,test) [共享文件](file://server/share/file.txt)");
		expect(doc.querySelectorAll("a")).toHaveLength(0);
		const standalone = renderWithTooltip(createElement(MarkdownText, { text: "[文件](file:///workspace/README.md)" }));
		expect(standalone.querySelectorAll("a")).toHaveLength(0);
	});

	it("纯文本、行内代码和代码块不自动转为文件链接", () => {
		const doc = render("src/main.ts\n\n`src/main.ts`\n\n```text\n[文件](src/main.ts)\n```");
		expect(doc.querySelectorAll("a")).toHaveLength(0);
		expect(doc.querySelector("code")?.textContent).toBe("src/main.ts");
	});
});
