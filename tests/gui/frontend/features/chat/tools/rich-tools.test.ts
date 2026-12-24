import { createElement } from "react";
import { projectToolOutput } from "../../../../../../src/host/history/tool-output.ts";
import { renderWithTooltip } from "../../../../helpers/render.ts";
import { describe, expect, it } from "vitest";
import { ToolResult } from "../../../../../../src/gui/frontend/features/chat/tools/tool-results.tsx";
import { fetchDetails, searchDetails } from "./rich-tool-fixtures.ts";

function render(name: string, details: unknown, content: unknown = []) {
	const tool = { id: "rich-tool", name, args: {}, state: "completed" as const, output: projectToolOutput(name, { content, details }, false) };
	return renderWithTooltip(createElement(ToolResult, { tool }));
}

it("编辑函数后，变更卡片也列出调用方的类型错误", () => {
	const item = { severity: "error", line: 3, column: 2, message: "Expected 2 arguments, but got 1." };
	const doc = render("edit", { diff: "+1 function run(a, b) {}", lsp: { diagnostics: {
		baseline: "known", items: [], related: [{ path: "caller.ts", baseline: "known", items: [item] }],
	} } });
	expect(doc.querySelector('pre[aria-label="代码检查"]')?.textContent).toBe(`related new error caller.ts:3:2: ${item.message}`);
});

describe("文件列表图标", () => {
	it("没有正文片段的搜索区域仍展示路径和声明", () => {
		const doc = render("grep", { regions: [{ path: "src/main.ts", declaration: "function main()" }] });
		expect(doc.querySelector(".result-path")?.textContent).toBe("src/main.ts");
		expect(doc.querySelector(".search-declaration")?.textContent).toBe("function main()");
		expect(doc.querySelector(".search-lines")).toBeNull();
	});
	it("find 区分目录和文件类型，同名文件使用相同图标", () => {
		const paths = ["src", "src/index.ts", "package.json", "nested/package.json"];
		const doc = render("find", { matches: paths.map(path => ({ path, kind: path === "src" ? "directory" : "file" })) });
		const icons = [...doc.querySelectorAll('.path-list .file-type-icon[aria-hidden="true"]')].map(icon => icon.innerHTML);
		expect(icons).toHaveLength(paths.length);
		expect(new Set(icons).size).toBe(3);
		expect(icons[2]).toBe(icons[3]);
		expect([...doc.querySelectorAll(".path-list code")].map(code => code.textContent)).toEqual(paths);
	});
});

describe("外部工具内容", () => {
	it("工具返回的 thinking 块保留原始字段，不当作助手思考", () => {
		const block = { type: "thinking", thinking: "工具数据", source: "external" };
		const doc = render("external", undefined, [block]);
		expect(doc.querySelector(".thinking")).toBeNull();
		expect(doc.querySelector("pre")?.textContent).toContain(block.thinking);
		expect(doc.querySelector("pre")?.textContent).toContain(block.source);
	});

	it.each(["script.ps1", "module.psm1"])("读取 %s 时按 PowerShell 高亮", (path) => {
		const content = "Get-ChildItem";
		const doc = render("read", { path, total_lines: 1, segments: [{ content, start_line: 1, end_line: 1 }] });
		expect(doc.querySelector("code.language-powershell")?.textContent).toContain(content);
	});

	it("历史 read 结果没有结构化详情时仍显示文件正文", () => {
		const text = "export const answer = 42;";
		const doc = render("read", undefined, [{ type: "text", text }]);
		expect(doc.querySelector("pre")?.textContent).toBe(text);
	});
	it("搜索结果允许网页链接，但标题不能注入 HTML，危险协议不可点击", () => {
		const doc = render("websearch", { status: "success", results: [
			...searchDetails.results,
			{ rank: 3, title: "<script>alert(1)</script>", url: "javascript:alert(1)" },
		] });
		expect(doc.querySelector('a[href="https://react.dev/learn?source=search"]')).not.toBeNull();
		expect(doc.querySelector("script")).toBeNull();
		expect(doc.querySelector('a[href^="javascript:"]')).toBeNull();
	});

	it("网页查找结果显示匹配数和片段数", () => {
		const doc = render("webfetch", { ...fetchDetails, range: { kind: "find", matches: 3, passages: [{ start: 0, end: 100 }, { start: 300, end: 400 }] } });
		expect(doc.querySelector(".web-fetch-result .tool-note")?.textContent).toContain("3 处匹配 · 2 个片段");
	});

	it("网页 Markdown 不自动加载远程图片，源码预览不作为 HTML 执行", () => {
		const markdown = render("webfetch", fetchDetails);
		expect(markdown.querySelector("img, iframe")).toBeNull();
		const source = render("webfetch", { ...fetchDetails, format: "source", preview: "<script>alert(1)</script>" });
		expect(source.querySelector("script")).toBeNull();
		expect(source.querySelector("pre")?.textContent).toContain("<script>alert(1)</script>");
	});
});
