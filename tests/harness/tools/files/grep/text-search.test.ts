import { describe, expect, it } from "vitest";

import { formatCompactGrepResult } from "../../../../../src/harness/tools/files/grep/presenter.ts";
import { fileResult } from "../../../../../src/harness/tools/files/workspace/calls.ts";
import { expectFailure } from "../result-fixtures.ts";
import { createGrepTestContext, firstRegion } from "./fixtures.ts";

const { seed, useConfig, search, grep } = createGrepTestContext();

describe("grep text search", () => {
	it("截断提示按全部候选统计可缩小的范围，不只统计已展示结果", async () => {
		await useConfig({ grep_result_limit: 1 });
		await seed("alpha/a.conf", "needle one\nneedle two\n");
		await seed("beta/b.conf", "needle three\n");
		const result = await grep("needle");
		expect(result.navigation?.narrow).toEqual([{ path: "alpha", count: 2 }, { path: "beta", count: 1 }]);
		const complete = await grep("needle", { path: ["beta"] });
		expect(complete).not.toHaveProperty("navigation");
		expect(formatCompactGrepResult(complete)).not.toContain("next:");
	});

	it("字节预算截断报告未纳入扫描的文件与后续范围", async () => {
		await useConfig({ grep_max_search_bytes: 1024 });
		for (const name of ["a", "b", "c"]) await seed(`${name}.conf`, `needle${"x".repeat(594)}`);
		const result = await grep("needle", { path: ["a.conf", "b.conf", "c.conf"] });
		expect(result.truncated_by).toContain("byte_limit");
		expect(result.stats.searched_files).toBe(1);
		expect(result.navigation?.incomplete).toEqual(["b.conf", "c.conf"]);
		expect(formatCompactGrepResult(result)).toContain('incomplete: ["b.conf","c.conf"]');
	});

	it("深度截断下的零命中保留具体未搜索子目录", async () => {
		await useConfig({ grep_max_depth: 1 });
		await seed("src/deep/a.conf", "needle\n");
		const result = await grep("needle", { path: ["src"] });
		expect(result.navigation?.incomplete).toEqual(["src/deep"]);
		expect(formatCompactGrepResult(result)).toContain('incomplete: ["src/deep"]');
	});

	it.each(["/absolute.ts", "../escape.ts", "a/../escape.ts", "bad\0glob"])("拒绝越界或 NUL glob %j", async (glob) => {
		expectFailure(await search({ query: "needle", glob }), "INVALID_PATH");
	});

	it("拒绝包含 NUL 路径的混合范围", async () => {
		expectFailure(await search({ query: "needle", path: [".", "bad\0path"] }), "INVALID_PATH");
	});

	it.each(["needle\nnext", "needle\rnext"])("拒绝 CR/LF 多行 query %j", async (query) => {
		expectFailure(await search({ query }), "INVALID_OPERATION");
	});

	it.each([
		["LF", "alpha\nNeedle42\nomega\n"],
		["CRLF", "alpha\r\nNeedle42\r\nomega\r\n"],
		["CR", "alpha\rNeedle42\romega\r"],
	] as const)("regex 对 %s 使用统一 logical line 语义", async (_newline, content) => {
		await seed("lines.txt", content);
		const result = await grep("Needle42");
		expect(firstRegion(result)).toMatchObject({ match_lines: [2], query_match: "verified" });
		expect(firstRegion(result).display_lines?.[0]?.text).toContain("Needle42");
	});

	it("非法正则提示切换到 literal，按字面量可找到原文", async () => {
		await seed("literal.ts", "const value = read(input);\n");
		const path = ["literal.ts"];
		const query = "read(input";
		expectFailure(await search({ path, query }), {
			code: "INVALID_REGEX", next: expect.stringContaining('mode="literal"'),
		});
		const literal = await grep(query, { path, mode: "literal" });
		expect(literal.query_mode).toBe("literal");
		expect(firstRegion(literal)).toMatchObject({
			query_match: "verified",
			match_lines: [1], matched_by: ["literal"],
			sources: ["text-literal"],
		});
		expect(formatCompactGrepResult(literal)).not.toContain("warning:");
	});

	it("literal 对合法正则文本仍保持精确匹配，零命中不是正则错误", async () => {
		await seed("literal.conf", "foo.bar\nfooXbar\n$schema\nitems[index]\n");
		for (const [query, line] of [["foo.bar", 1], ["$schema", 3], ["items[index]", 4]] as const) {
			const result = await grep(query, { mode: "literal" });
			expect(result.regions).toMatchObject([{ match_lines: [line], query_match: "verified" }]);
		}
		const missing = await grep("missing(", { path: ["literal.conf"], mode: "literal" });
		expect(missing.regions).toEqual([]);
		const regex = await grep("foo.bar", { path: ["literal.conf"], mode: "regex" });
		expect(regex.regions).toHaveLength(2);
	});

	it("AST 外文本使用单行协议，并对同一行的多个 occurrence 去重", async () => {
		await seed("facts.conf", "needle needle\n");
		const verified = await grep("needle", { path: ["facts.conf"] });
		expect(verified.regions).toMatchObject([{
			path: "facts.conf", kind: "text", matched_by: ["regex"], match_lines: [1],
			display_lines: [{ line: 1, text: "needle needle", type: "match" }],
		}]);
		expect(formatCompactGrepResult(verified)).toContain("facts.conf:1: needle needle");
		expect(formatCompactGrepResult(verified)).not.toContain("kind=text");

		await seed("semantic.conf", "authentication request rejected\n");
		const semantic = await grep("authentication rejected", { path: ["semantic.conf"] });
		expect(firstRegion(semantic)).toMatchObject({ kind: "text", query_match: "semantic", matched_by: ["lexical"] });
		expect(firstRegion(semantic)).not.toHaveProperty("match_lines");
		expect(fileResult("grep", semantic)).toEqual(semantic);
	});

	it("远端 verified 结果必须携带非空的命中行号", async () => {
		await seed("hit.conf", "needle\n");
		const result = await grep("needle");
		const { match_lines, ...region } = firstRegion(result);
		expect(match_lines).toEqual([1]);
		expect(fileResult("grep", result)).toEqual(result);
		for (const invalid of [region, { ...region, match_lines: [] }, { ...region, match_lines: [1, "2"] }]) {
			expect(() => fileResult("grep", { ...result, regions: [invalid] })).toThrow("Invalid remote grep result");
		}
	});

	it("按英文词组查找带缩写的函数名", async () => {
		await seed("service.ts", "export function startHTTPServer() {}\n");
		const result = await grep("http server");
		expect(firstRegion(result)).toMatchObject({ path: "service.ts", symbol: "startHTTPServer" });
	});

	it("用中文短语搜索函数内的注释时展示匹配行", async () => {
		await seed("service.ts", "function setup() {\n  // 工作区 配置\n}\n");
		const result = await grep("工作区-配置");
		expect(firstRegion(result)).toMatchObject({ path: "service.ts", kind: "text", start_line: 2 });
		expect(formatCompactGrepResult(result)).toContain("工作区 配置");
	});

	it("同文件 text region 只在模型文本中分组，候选和结果限制仍逐行计算", async () => {
		await useConfig({ grep_result_limit: 2, grep_regional_display_limit: 1 });
		await seed("grouped.conf", [
			"needle first",
			"needle second",
			"needle third",
		].join("\n"));

		const result = await grep("needle", { path: ["grouped.conf"] });
		expect(result).toMatchObject({
			total_candidates: 3,
			returned_regions: 2,
			returned_files: 1,
			truncated_by: ["result_limit"],
		});
		expect(result.regions.map((region) => region.match_lines)).toEqual([[1], [2]]);
		const output = formatCompactGrepResult(result);
		expect(output).toContain("grouped.conf:\n  1: needle first\n  2: needle second");
		expect(output.match(/grouped\.conf/g)).toHaveLength(1);
	});

	it("超长 Unicode 行围绕真实匹配点安全截取", async () => {
		const line = `${"前".repeat(300)}😀needle目标${"后".repeat(300)}`;
		await seed("unicode.conf", `${line}\n`);
		const result = await grep("needle");
		const evidence = firstRegion(result).display_lines?.[0]?.text;
		expect(evidence).toBeDefined();
		expect([...(evidence ?? "")]).toHaveLength(240);
		expect(evidence).toContain("😀needle目标");
		expect(evidence?.startsWith("...")).toBe(true);
		expect(evidence?.endsWith("...")).toBe(true);
	});

	it("regex 正确处理空行、UTF-8 BOM、逐行状态重置和无字面锚点表达式", async () => {
		await seed("empty.txt", "value\n\n");
		const empty = await grep("^$", { path: ["empty.txt"] });
		expect(empty.regions.map((region) => region.match_lines)).toEqual([[2]]);

		await seed("bom.txt", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Needle42\n")]));
		const bom = await grep("^Needle\\d+$", { path: ["bom.txt"] });
		expect(firstRegion(bom)).toMatchObject({ match_lines: [1] });
		expect(firstRegion(bom).display_lines?.[0]?.text).toBe("Needle42");

		await seed("state.txt", "a1\na2\n---\n");
		const reset = await grep("\\d", { path: ["state.txt"] });
		expect(reset.regions.map((region) => region.match_lines)).toEqual([[1], [2]]);
		const anchorless = await grep("^[-]+$", { path: ["state.txt"] });
		expect(anchorless.regions.map((region) => region.match_lines)).toEqual([[3]]);
	});

	it("行首 U+FEFF 在流式文本和整文件代码搜索中都可匹配", async () => {
		for (const file of ["lines.txt", "lines.ts"]) {
			await seed(file, "\uFEFF\uFEFFneedle\nneedle\n\uFEFFneedle\n");
		}
		const result = await grep("^\\uFEFFneedle$");
		for (const path of ["lines.ts", "lines.txt"]) {
			const lines = result.regions.filter(region => region.path === path).flatMap(region => region.match_lines ?? []);
			expect(lines.sort((a, b) => a - b)).toEqual([1, 3]);
		}
	});

	it("中文注释 regex 只返回携带可复核 match_lines 的真实文本行", async () => {
		const query = "代码索引使用的详细结果；保留 parser 失败状态与文件级 import 事实。";
		await seed("design.ts", `export const unrelated = true;\n// ${query}\nexport function lexicalOnly() { return unrelated; }\n`);
		const result = await grep(query);
		expect(result.regions).toMatchObject([{ path: "design.ts", kind: "text", match_lines: [2], query_match: "verified" }]);
	});

	it("流式搜索大文件时能定位末行的正则命中", async () => {
		await seed("large.txt", `${"padding\n".repeat(140_000)}LargeNeedle\n`);
		const result = await grep("LargeNeed\\w+");
		expect(firstRegion(result)).toMatchObject({ path: "large.txt", query_match: "verified", match_lines: [140_001] });
	});

	it("同一坏文件的所有显式路径都失败，目录仍可独立成功", async () => {
		await seed("bad.txt", Buffer.from([0xff]));
		const paths = ["bad.txt", "./bad.txt"];
		const scope_errors = paths.map(path => ({ path, error: { code: "ENCODING_UNSUPPORTED" } }));
		const inPaths = (path: string[]) => search({ path, query: "needle" });
		expect(await inPaths(paths)).toMatchObject({ status: "failed", error: { details: { scope_errors } } });
		expect(await inPaths([".", ...paths])).toMatchObject({ status: "success", paths: ["."], scope_errors });
		await seed("bad.txt", "needle");
		expect(await inPaths(paths)).toMatchObject({ paths: ["bad.txt"], stats: { searched_files: 1, text_hits: 1 } });
	});

	it("累计正文预算在下一文件前停止扫描并报告 byte_limit", async () => {
		await useConfig({ grep_max_search_bytes: 1024 });
		await seed("a.txt", `Needle42\n${"a".repeat(700)}`);
		await seed("b.txt", `Needle42\n${"b".repeat(700)}`);
		const result = await grep("Needle42");
		expect(result.regions.map((region) => region.path)).toEqual(["a.txt"]);
		expect(result.stats).toMatchObject({ searched_files: 1, searched_bytes: 709, parsed_files: 0 });
		expect(result.truncated_by).toContain("byte_limit");
	});

	it("高频匹配达到保留上限时仍报告完整命中数", async () => {
		await seed("hits.txt", "你😀hit\n".repeat(10_003));
		const result = await grep("hit");
		expect(result.stats).toMatchObject({ text_hits: 10_003, dropped_text_hits: 3 });
		expect(result.truncated_by).toContain("result_limit");
		expect(firstRegion(result).display_lines?.[0]?.text).toBe("你😀hit");
	});

	it("代码结果保留声明和真实命中行，不附带无关函数正文", async () => {
		await useConfig({ grep_ast_max_file_bytes: 65536 });
		await seed("large.ts", [
			"export function largeFunction() {",
			...Array.from({ length: 70 }, (_, index) => `  const padding${index} = '${"value ".repeat(8)}';`),
			"  return needle;", "}",
		].join("\n"));
		const result = await grep("needle");
		expect(firstRegion(result)).toMatchObject({ path: "large.ts", symbol: "largeFunction", match_lines: [72] });
		const output = formatCompactGrepResult(result);
		expect(output).toContain("return needle;");
		expect(output).not.toContain("padding0");
		for (const field of ["kind=", "roles=", "matched-by=", "declaration:"]) expect(output).not.toContain(field);
	});

	it("长声明有界展示，真实候选不因正文长度而丢失", async () => {
		await useConfig({ grep_ast_max_file_bytes: 65536 });
		const parameters = Array.from({ length: 400 }, (_, index) => `parameter${index}: string`).join(", ");
		await seed("long.ts", `function oversized(${parameters}) {\nreturn needle;\n}\n`);
		const result = await grep("needle");
		expect(result.regions).toHaveLength(1);
		expect(firstRegion(result).declaration).toHaveLength(240);
		expect(result.truncated_by).toEqual([]);
	});

	it("结果限制保留相关性头部，相关性接近的后续候选分散到不同文件", async () => {
		await useConfig({ grep_result_limit: 6 });
		await seed("a.ts", Array.from({ length: 8 }, (_, index) => `function call${String(index).padStart(2, "0")}() { return needle; }`).join("\n"));
		for (let index = 8; index < 40; index++) await seed(`b${index}.ts`, `function call${index}() { return needle; }\n`);
		const result = await grep("needle");
		expect(result.regions).toHaveLength(6);
		expect(new Set(result.regions.map((region) => region.path)).size).toBeGreaterThan(1);
		expect(result.truncated_by).toContain("result_limit");
		await useConfig({ grep_result_limit: 40 });
		const complete = await grep("needle");
		expect(complete).toMatchObject({ returned_regions: 40, truncated_by: [] });
		expect(result.regions.slice(0, 4)).toEqual(complete.regions.slice(0, 4));
		await useConfig({ grep_result_limit: 1 });
		const first = await grep("needle");
		expect(firstRegion(first)).toEqual(firstRegion(result));
	});
});
