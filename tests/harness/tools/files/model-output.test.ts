import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FileCall } from "../../../../src/harness/tools/files/workspace/calls.ts";

import { NativeFileSystemError } from "../../../../src/harness/workspace/filesystem/contracts/native.ts";
import { NodeNativeFileSystem } from "../../../../src/harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { lspManager as lspFileHooks } from "../../../../src/harness/workspace/lsp/index.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";
import { openFileTools, textResult } from "./fixture.ts";

describe("文件工具的模型输出", () => {
	const workspace = useTempDir("o-pi-file-output-");
	useTestConfigs();
	afterEach(() => vi.restoreAllMocks());

	let run: ReturnType<typeof openFileTools>["run"];
	beforeEach(() => {
		const tools = openFileTools(workspace.path);
		onTestFinished(tools.close);
		run = tools.run;
	});

	it("编辑时格式不匹配，模型可以按转义后的提示重试", async () => {
		const path = "check.txt";
		await writeFile(join(workspace.path, path), "if (a < b) {\r\n\tcall();\r\n}\r\n");
		await run("read", { path });
		const failed = await run("edit", { path, edits: [{ old: "if (a < b) {\n  call();\n}\n", new: "call();" }] });
		expect(textResult(failed)).toContain('line 1 old="if (a &lt; b) {\\r\\n\\tcall();\\r\\n}\\r\\n"');
		expect(textResult(failed)).toContain("next: Retry with the candidate old text");
	});

	it("写入失败沿用简短提示，不泄漏原生操作、异常名或内部路径", async () => {
		vi.spyOn(NodeNativeFileSystem.prototype, "atomicReplace").mockRejectedValue(
			new NativeFileSystemError("access-denied", "internal-atomic-operation", "/private/internal-path"),
		);
		const result = await run("write", { path: "denied.txt", content: "private content" });
		expect(result.isError).toBe(true);
		expect(textResult(result)).toBe("<error>\nFile could not be written.\n</error>");
		expect(result.details).toMatchObject({ status: "failed", error: { code: "ACCESS_DENIED" } });
	});

	it("分段读取后可编辑，模型收到紧凑文本，完整结构留在 details", async () => {
		const path = "ranges.txt";
		await writeFile(join(workspace.path, path), "one\nskipped\nthree\nfour\n");
		const read = await run("read", { path, lines: "3-4,1" });
		expect(read.structuredContent).toBe(textResult(read));
		expect(textResult(read)).toContain('lines="1-1,3-4/4"');
		expect(textResult(read)).not.toContain("skipped");
		expect(read.details).toMatchObject({ path, segments: [{ content: "one\n" }, { content: "three\nfour\n" }], encoding: "utf-8", bom: false });
		const edit = await run("edit", { path, edits: [{ old: "three", new: "THREE" }] });
		expect(textResult(edit)).not.toContain('"diff"');
		expect(edit.details).toMatchObject({ status: "applied", path, replacements: 1, diff: expect.stringContaining("+3 THREE") });
	});

	it("显式读取被忽略的文本和 PDF 时，摘要和详情均保留忽略来源", async () => {
		await writeFile(join(workspace.path, ".piignore"), "notes.*\n");
		await writeFile(join(workspace.path, "notes.txt"), "notes");
		await writeFile(join(workspace.path, "notes.pdf"), await readFile(new URL("./fixtures/read/two-page.pdf", import.meta.url)));
		for (const path of ["notes.txt", "notes.pdf"]) {
			const result = await run("read", { path });
			expect(result.details).toMatchObject({ path, ignored: true, ignore_source: ".piignore" });
			expect(result.content[0]?.text).toContain('ignored=".piignore"');
		}
	});

	it("图片读取返回可内联图片和说明", async () => {
		const data = "R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=";
		await writeFile(join(workspace.path, "pixel.gif"), Buffer.from(data, "base64"));
		const image = await run("read", { path: "pixel.gif" });
		const block = { type: "image", data, mimeType: "image/gif" };
		expect(image.content).toEqual([{ type: "text", text: expect.any(String) }, block]);
		expect(image.structuredContent).toEqual({ ...block, note: textResult(image) });
	});

	it("PDF 模型内容按摘要、物理页码标记和图片交替返回", async () => {
		const path = "notes & docs.pdf";
		await writeFile(join(workspace.path, path), await readFile(new URL("./fixtures/read/two-page.pdf", import.meta.url)));
		const result = await run("read", { path });
		expect(result.structuredContent).toEqual({ type: "pdf", content: result.content });
		expect(result.content).toHaveLength(5);
		expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringMatching(/^<pdf /u) });
		for (const field of [
			'path="notes &amp; docs.pdf"',
			'pages="1-2/2"',
			'title="Stage 2 PDF"',
			'author="Pi Tests"',
		]) expect(result.content[0]?.text).toContain(field);
		const pages = [{ number: 1, label: "i" }, { number: 2, label: "A-1" }];
		for (const { number, label } of pages) {
			const marker = result.content[number * 2 - 1];
			expect(marker).toMatchObject({ type: "text", text: expect.stringContaining(`number="${number}"`) });
			expect(marker?.text).toContain(`label="${label}"`);
			expect(result.content[number * 2]).toMatchObject({ type: "image", mimeType: "image/png" });
		}
		for (const block of result.content.filter((item) => item.type === "text")) {
			expect(block.text).not.toContain(result.content[2]?.data);
			expect(block.text).not.toContain(result.content[4]?.data);
		}
		expect(result.details).toMatchObject({ path, media_type: "pdf", pages });
	});

	it("写入后逐条展示诊断与修复提示，编辑修好后不再输出诊断", async () => {
		const calls = Array.from({ length: 10 }, (_, i) => `run(${i});`);
		vi.spyOn(lspFileHooks, "afterMutation")
			.mockResolvedValueOnce({ status: "errors", file_errors: calls.length, file_warnings: 0, baseline: "unknown",
				items: calls.map((_, i) => ({ severity: "error", line: i + 1, column: 1, message: "Cannot find name 'run'",
					...(i === 0 ? { hint: "Import run from <module>" } : {}) })) })
			.mockResolvedValueOnce({ status: "clean", file_errors: 0, file_warnings: 0, baseline: "known", items: [] });
		const path = "app.ts";
		await writeFile(join(workspace.path, "runner.ts"), "export const run = (n: number) => n;");
		const result = await run("write", { path, content: calls.join("\n") });
		const lines = textResult(result).split("\n").slice(1, -1);
		expect(lines).toHaveLength(calls.length + 1);
		expect(lines[1]).toBe("hint: Import run from &lt;module&gt;");
		for (let i = 1; i <= calls.length; i++) expect(lines).toContain(`error ${i}:1 (causality uncertain): Cannot find name 'run'`);
		const fixed = await run("edit", { path, edits: [{ old: "run(0);", new: 'import { run } from "./runner";\nrun(0);' }] });
		expect(textResult(fixed)).toMatch(/^<edit [^\n]+\/>$/u);
	});

	it("文件工具失败结果给模型返回紧凑 error tag", async () => {
		const cwd = workspace.path;
		await writeFile(join(cwd, "a.ts"), "const one = 1;\n", "utf8");
		for (const [tool, params] of [
			["find", { query: " " }],
			["grep", { query: "[" }],
			["read", { path: "missing.ts" }],
			["write", { path: ".git/config", content: "x" }],
			["edit", { path: "a.ts", edits: [{ old: "one", new: "two" }] }],
		] satisfies FileCall[]) {
			const result = await run(tool, params);
			const text = textResult(result);
			expect(text).toMatch(/^<error>\n[^]+\n<\/error>$/);
			expect(text).not.toContain("\n  ");
			expect(result.details).toMatchObject({ status: "failed" });
		}
	});

	it("grep 部分成功时向模型报告缺失范围，统计和角色只留在 details", async () => {
		await writeFile(join(workspace.path, "a.ts"), "const one = 1;\n");
		const result = await run("grep", { query: "one", path: [".", "missing"] });
		const text = textResult(result);
		expect(text).toContain("partial; scope_errors=missing:PATH_NOT_FOUND");
		expect(text).toContain("a.ts");
		expect(text).not.toMatch(/roles=|approx_tokens|matched-by=/u);
		expect(result.details).toMatchObject({
			paths: ["."], scope_errors: [{ path: "missing", error: { code: "PATH_NOT_FOUND" } }], approx_tokens: expect.any(Number),
			stats: { searched_files: 1 }, regions: [{ roles: expect.any(Array) }],
		});
	});
});
