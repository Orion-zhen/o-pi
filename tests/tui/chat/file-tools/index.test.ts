import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { useTempDir } from "../../../helpers/lifecycle.ts";
import { cardText, toolCard } from "../tool-card.ts";

const temp = useTempDir("o-pi-file-card-");
afterEach(() => { vi.restoreAllMocks(); });

it("ls 显示出错路径；没有结构化详情的 SDK 中断仍显示原文", () => {
	const card = toolCard("ls", { path: "missing" });
	card.updateResult({ content: [], isError: true, details: {
		status: "failed", error: { code: "PATH_NOT_FOUND", message: "Directory does not exist.", path: "missing" },
	} });
	for (const value of ["PATH_NOT_FOUND", "missing"]) expect(cardText(card)).toContain(value);

	const cancelled = toolCard("read", { path: "large.pdf" });
	cancelled.updateResult({ content: [{ type: "text", text: "Operation aborted" }], isError: true });
	expect(cardText(cancelled)).toContain("Operation aborted");
});

it("工具结果正文保留终端超链接的显示文字", () => {
	const card = toolCard("read", { path: "notes.txt" });
	const link = "\x1b]8;;https://example.org\x1b\\文档\x1b]8;;\x1b\\";
	card.updateResult({ content: [{ type: "text", text: `参见${link}。` }], isError: false });
	expect(cardText(card)).toContain("参见文档。");
	expect(card.render(80).join("\n")).not.toContain("https://example.org");
});

it("find 搜索多个目录时同时呈现匹配和无法读取的目录", () => {
	const paths = ["src", "missing"];
	const card = toolCard("find", { query: "main", path: paths });
	card.updateResult({ content: [], isError: false, details: {
		status: "success", query: "main", path: "src", paths, total_candidates: 1, total_matches: 1, returned_matches: 1,
		matches: [{ path: "src/main.ts", kind: "file" }], stats: { traversed_entries: 1, ignored_entries: 0, skipped_entries: 0 },
		truncated_by: [], scope_errors: [{ path: "missing", error: { code: "PATH_NOT_FOUND", message: "missing" } }],
	} });
	expect(cardText(card)).toContain("1 scope error");
	card.setExpanded(true);
	for (const value of ["src/main.ts", "missing", "PATH_NOT_FOUND"]) expect(cardText(card)).toContain(value);
});

it("read 多段文本折叠显示行号，展开显示对应正文", () => {
	const path = "ranges.txt";
	const card = toolCard("read", { path, lines: "1,8-9" });
	card.updateResult({ content: [], isError: false, details: {
		path, segments: [{ start_line: 1, end_line: 1, content: "one\n" }, { start_line: 8, end_line: 9, content: "eight\nnine\n" }],
		total_lines: 10, size_bytes: 50, version: "v", encoding: "utf-8", newline: "lf", bom: false, truncated: false,
	} });
	expect(cardText(card)).toContain("1-1,8-9/10");
	card.setExpanded(true);
	expect(cardText(card)).toContain('<lines range="8-9">');
	expect(cardText(card)).toContain("eight");
});

it("回放 PDF 结果时保留旧版页提示，不把图片数据当作正文", () => {
	const path = "docs/spec.pdf";
	const data = Buffer.from("page image payload").toString("base64");
	const card = toolCard("read", { path, pages: "2" });
	card.updateResult({ content: [{ type: "image", mimeType: "image/png", data }], isError: false, details: {
		path, media_type: "pdf", mime_type: "application/pdf", size_bytes: 2048, version: "v", total_pages: 10,
		truncated: false, metadata: {}, pages: [{ number: 2, label: "ii", width_points: 300, height_points: 200,
			rotation: 0, image: { mime_type: "image/png", data }, hints: ["[Image resized to 600x400.]"] }],
	} });
	expect(cardText(card)).toContain("attached");
	expect(cardText(card)).not.toContain(data);
	card.setExpanded(true);
	const output = cardText(card);
	for (const value of ["page 2", "label ii", "300x200 pt", "600x400"]) expect(output).toContain(value);
	expect(output).not.toContain(data);
});

it("write 保留原生流式预览，展开完成卡可查看全部诊断", () => {
	const path = "app.ts";
	const card = toolCard("write", { path, content: "const" }, { cwd: temp.path });
	card.updateArgs({ path, content: "const value = missing;" });
	expect(cardText(card)).toContain("const value = missing;");
	card.setArgsComplete();
	const items = Array.from({ length: 12 }, (_, i) => ({ severity: "error", line: i + 1, column: 1, message: `problem [${i}]` }));
	card.updateResult({ content: [], isError: false, details: {
		status: "written", path, bytes: 22, diff: "+1 const value = missing;", action: "create", after_version: "v", after_size_bytes: 22,
		lsp: { diagnostics: { status: "errors", baseline: "unknown", file_errors: items.length, file_warnings: 0, items } },
	} });
	expect(cardText(card)).toContain("LSP 12 errors");
	card.setExpanded(true);
	const output = cardText(card);
	for (const item of items) expect(output).toContain(item.message);
});

const args = { path: "app.ts", edits: [{ old: "old", new: "new" }] };
const diff = "-1 old\n+1 new";

it("本地 edit 在参数收齐后预览 diff，随展开、进度和完成状态更新", async () => {
	await writeFile(join(temp.path, args.path), "old\n");
	const card = toolCard("edit", { path: " " }, { cwd: temp.path });
	expect(cardText(card)).toMatch(/edit\s+\?/);
	card.setExpanded(true);
	expect(cardText(card)).not.toContain("-1 old");
	card.updateArgs(args);
	card.setArgsComplete();
	await vi.waitFor(() => expect(cardText(card)).toContain("-1 old"));
	card.setExpanded(false);
	expect(cardText(card)).not.toContain("-1 old");
	card.markExecutionStarted();
	card.updateResult({ content: [], isError: false, details: {
		status: "post-processing", diff, replacements: 1, lsp: { status: "running", errors: 0, warnings: 0 },
	} }, true);
	expect(cardText(card)).toContain("LSP checking");
	card.updateResult({ content: [], isError: false, details: {
		status: "applied", path: args.path, replacements: 1, diff, old_version: "old", new_version: "new", old_size_bytes: 4, new_size_bytes: 4,
	} });
	card.setExpanded(true);
	const output = cardText(card);
	expect(output).toContain("+1 new");
	expect(output.match(/\bedit\b/g)).toHaveLength(1);
});

it("远端 edit 不探测本地文件，只在执行端返回 diff 后显示预览", async () => {
	const preview = vi.spyOn(await import("../../../../src/harness/file-tools/pi/preview-edit.ts"), "previewEditWorkspace");
	const card = toolCard("edit", args, { cwd: temp.path, previewLocal: false });
	card.setExpanded(true);
	card.setArgsComplete();
	card.markExecutionStarted();
	expect(cardText(card)).not.toContain("-1 old");
	card.updateResult({ content: [], isError: false, details: { status: "editing", diff, replacements: 1 } }, true);
	expect(cardText(card)).toContain("-1 old");
	await vi.dynamicImportSettled();
	expect(preview).not.toHaveBeenCalled();
});
