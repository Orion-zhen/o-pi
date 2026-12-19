import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { formatCompactGrepResult } from "../../../../../src/harness/tools/files/grep/presenter.ts";
import { LocalFileTools } from "../../../../../src/harness/tools/files/workspace/local-tools.ts";
import { executeFile } from "../../../../helpers/file-invocation.ts";
import { createGrepTestContext, firstRegion } from "./fixtures.ts";

const { file, external, seed, useConfig, grep } = createGrepTestContext();

describe("grep local search", () => {
	it("工作线程解析技能脚本时保留原始逻辑路径和函数归属", async () => {
		await useConfig({ grep_ast_max_file_bytes: 300_000 });
		const script = "export function example() { return 'needle'; }\n" + " ".repeat(262_144);
		await writeFile(external("example.ts"), script);
		const host = new LocalFileTools();
		const logicalRoot = "skill://demo";
		try {
			const search = (query: string) => executeFile(["grep", { path: [logicalRoot], query }], {
				host, cwd: file(),
				pathAccess: { mounts: [{ logicalRoot, nativeRoot: external() }], managedSchemes: ["skill"] },
			});
			const region = { path: "skill://demo/example.ts", symbol: "example" };
			expect(await search("needle")).toMatchObject({ regions: [region] });
			expect(await search("example needle")).toMatchObject({ regions: [region] });
		} finally { host.dispose(); }
	});

	it.each([
		["ts", "export function target() { return 'needle'; }", 1],
		["tsx", "export function target() { return <div>needle</div>; }", 1],
		["js", "export function target() { return 'needle'; }", 1],
		["py", "def target():\n    return 'needle'\n", 2],
		["go", "package main\nfunc target() string { return \"needle\" }", 2],
		["rs", "pub fn target() -> &'static str { \"needle\" }", 1],
		["c", "const char *target(void) { return \"needle\"; }", 1],
		["cpp", "const char *target() { return \"needle\"; }", 1],
		["sh", "target() { echo needle; }", 1],
	] as const)("%s 正文命中返回所属函数和行号", async (extension, content, line) => {
		await seed(`target.${extension}`, content);
		const result = await grep("needle");
		expect(result.regions).toMatchObject([{ symbol: "target", query_match: "verified", match_lines: [line] }]);
	});

	it("嵌套函数中的命中归属最小函数，外层命中仍归属外层", async () => {
		await seed("nested.ts", [
			"export function outer() {",
			"  console.log('needle');",
			"  function inner() {",
			"    return 'needle';",
			"  }",
			"  return inner() + 'needle';",
			"}",
		].join("\n"));
		const result = await grep("needle");
		expect(result.regions).toHaveLength(2);
		expect(result.regions).toEqual(expect.arrayContaining([
			expect.objectContaining({ start_line: 1, end_line: 7, match_lines: [2, 6] }),
			expect.objectContaining({ start_line: 3, end_line: 5, match_lines: [4] }),
		]));
	});

	it("结构化路径命中不会被靠前文件中的重复正文命中挤出结果窗口", async () => {
		await useConfig({ grep_result_limit: 6 });
		await seed("aaa/noise.ts", Array.from(
			{ length: 9 },
			(_, index) => `export function unrelated${index}() { return find(${index}); }`,
		).join("\n"));
		await seed("src/file-tools/find/command.ts", "export function executeSearch() { return find('target'); }\n");
		const result = await grep("find");
		expect(result.regions[0]).toMatchObject({
			path: "src/file-tools/find/command.ts",
			symbol: "executeSearch",
		});
		expect(result.truncated_by).toContain("result_limit");
	});

	it("path 默认 workspace，并按 symbol 返回 body-free 语法锚点", async () => {
		await seed("auth.ts", "export function login() {\n  return issueToken();\n}\n");
		const result = await grep("login");
		expect(result).toMatchObject({ status: "success", path: "." });
		expect(firstRegion(result)).toMatchObject({ path: "auth.ts", symbol: "login", declaration: "export function login()" });
		expect(firstRegion(result)).not.toHaveProperty("content");
		const text = formatCompactGrepResult(result);
		expect(text).toContain("<grep>");
		expect(text).not.toContain('query="login"');
		expect(text).toContain("</grep>");
		expect(text).not.toContain("tokens");
	});

	it.each([
		{ limit: 1, shown: [2] },
		{ limit: 2, shown: [2, 5] },
		{ limit: 4, shown: [2, 3, 4, 5] },
	])("区域展示限制 $limit 均匀选择代表行且保留完整命中", async ({ limit, shown }) => {
		await useConfig({ grep_regional_display_limit: limit });
		const lines = [
			"export function collect() {",
			"  consume(needle);",
			"  transform(needle);",
			"  validate(needle);",
			"  return needle;",
			"}",
		];
		await seed(`multi-${limit}.ts`, lines.join("\n"));

		const result = await grep("needle");
		const region = firstRegion(result);
		expect(region).toMatchObject({ start_line: 1, end_line: 6, match_lines: [2, 3, 4, 5] });
		expect(region.display_lines?.map((line) => line.line)).toEqual(shown);
		const output = formatCompactGrepResult(result);
		for (const line of shown) expect(output).toContain(`  ${line}: ${lines[line - 1]}`);
	});

	it("workspace 内绝对 path 会按 workspace-relative path 检索", async () => {
		await seed("src/auth.ts", "export function login() { return true; }\n");
		const result = await grep("login", { path: [file("src")] });
		expect(result).toMatchObject({ status: "success", path: "src" });
		expect(firstRegion(result)).toMatchObject({ path: "src/auth.ts", symbol: "login" });
	});

	it("workspace 外绝对 path 可以检索", async () => {
		await writeFile(external("external.ts"), "export function externalNeedle() { return true; }\n");
		const result = await grep("externalNeedle", { path: [external()] });
		expect(result).toMatchObject({ status: "success", path: path.normalize(external()) });
		expect(firstRegion(result)).toMatchObject({ path: external("external.ts").replaceAll("\\", "/"), symbol: "externalNeedle" });
	});

	it("普通 query 不生成关系候选", async () => {
		await seed("service.ts", "export function login() {\n  return issueToken();\n}\nfunction issueToken() { return 't'; }\n");
		await seed("route.ts", "import { login } from './service';\nexport function handle() {\n  return login();\n}\n");
		const result = await grep("login");
		expect(firstRegion(result)).toMatchObject({ path: "service.ts", symbol: "login" });
		expect(result.regions.every((region) => region.query_match === "verified")).toBe(true);
		expect(formatCompactGrepResult(result)).not.toContain("calls: issueToken");
	});

	it("支持 qualified symbol", async () => {
		await seed("auth.ts", "export class AuthService {\n  async login(credentials: Credentials): Promise<Session> {\n    return issueToken();\n  }\n}\n");
		const result = await grep("AuthService.login");
		expect(firstRegion(result)).toMatchObject({ symbol: "AuthService.login" });
		expect(firstRegion(result).matched_by).toContain("exact-qualified-symbol");
	});

	it("camelCase、snake_case、路径和 docstring 能被自然语言召回", async () => {
		await seed("src/session_token.py", 'def issue_session_token(user):\n    """create authentication flow token"""\n    return user.id\n');
		const result = await grep("authentication flow session token");
		expect(firstRegion(result)).toMatchObject({ path: "src/session_token.py", symbol: "issue_session_token" });
		expect(firstRegion(result).matched_by).toContain("lexical");
	});

	function semanticCandidate(name: string) {
		return [
			`export function ${name}Candidate() {`,
			"  const authentication = true;",
			"  const flow = true;",
			"  return token;",
			"}",
		].join("\n");
	}

	it("related result 配置在排序后静默限制 semantic region", async () => {
		await useConfig({ grep_related_result_limit: 2 });
		for (const name of ["alpha", "beta", "gamma"]) await seed(`${name}.ts`, semanticCandidate(name));

		const result = await grep("authentication flow token");
		expect(result).toMatchObject({
			total_candidates: 2,
			returned_regions: 2,
			truncated_by: [],
			stats: { dropped_related_results: 1 },
		});
		expect(result.regions.every((region) => region.query_match === "semantic")).toBe(true);
		const output = formatCompactGrepResult(result);
		expect(output).not.toContain("truncated=");
		expect(output).not.toContain("omitted");
	});

	it("related result limit 为 0 时只禁用 semantic region", async () => {
		await useConfig({ grep_related_result_limit: 0 });
		await seed("candidates.ts", [
			semanticCandidate("semantic"),
			"export function verifiedCandidate() {",
			"  return 'DirectNeedle';",
			"}",
		].join("\n"));

		const related = await grep("authentication flow token");
		expect(related).toMatchObject({
			total_candidates: 0,
			returned_regions: 0,
			truncated_by: [],
			regions: [],
		});
		expect(related.stats.dropped_related_results).toBeGreaterThan(0);
		expect(related.ranking).toMatchObject({ candidate_count: related.stats.dropped_related_results, eligible_candidate_count: 0 });
		expect(formatCompactGrepResult(related)).not.toContain("truncated=");

		const verified = await grep("DirectNeedle");
		expect(verified.returned_regions).toBe(1);
		expect(firstRegion(verified).query_match).toBe("verified");
	});

	it("有序且集中的同行命中优于反序散布命中", async () => {
		const padding = Array.from({ length: 16 }, (_, index) => `  const gap${index} = ${index};`);
		await seed("proximity.ts", [
			"export function scatteredTarget() {",
			"  gamma();",
			...padding,
			"  beta();",
			...padding,
			"  return alpha();",
			"}",
			"export function orderedTarget() {",
			"  return alpha(beta(gamma));",
			"}",
		].join("\n"));

		const result = await grep("Alpha Beta Gamma");

		expect(firstRegion(result)).toMatchObject({ symbol: "orderedTarget", query_match: "semantic" });
	});

	it("将 phrase 文本候选折叠到最小 enclosing region", async () => {
		const padding = Array.from({ length: 90 }, (_, index) => `  const padding${index} = ${index};`).join("\n");
		await seed("large.ts", `export function focusedConcept() {\n  // authentication flow token\n${padding}\n  return true;\n}\n`);
		await seed("small.ts", [
			"export function scatteredConcept() {",
			"  const token = create();",
			"  const unrelated = true;",
			"  return flow(authentication, token, unrelated);",
			"}",
		].join("\n"));

		const result = await grep("Authentication Flow Token");

		expect(firstRegion(result)).toMatchObject({ path: "large.ts", symbol: "focusedConcept", kind: "function", query_match: "semantic" });
		expect(firstRegion(result).matched_by).toContain("lexical");
	});

	it("regex 区分大小写并将同一代码单元的多个真实命中聚合", async () => {
		await seed("a.ts", "export function demo() {\n  const Token = 'Token';\n  const token = 'token';\n  return Token;\n}\n");
		const result = await grep("Token");
		expect(result.regions).toEqual([
			expect.objectContaining({
				path: "a.ts",
				kind: "function",
				symbol: "demo",
				query_match: "verified",
				match_lines: [2, 4],
			}),
		]);
		expect(result.stats.parsed_files).toBe(1);
	});

	it("同一 method 的多个命中聚合，两个 sibling methods 保持独立锚点", async () => {
		await seed("methods.ts", [
			"export class Service {",
			"  first() {",
			"    consume(needle);",
			"    return needle;",
			"  }",
			"  second() {",
			"    return needle;",
			"  }",
			"}",
		].join("\n"));
		const result = await grep("needle");
		expect(result.regions).toEqual([
			expect.objectContaining({ symbol: "Service.first", start_line: 2, end_line: 5, match_lines: [3, 4] }),
			expect.objectContaining({ symbol: "Service.second", start_line: 6, end_line: 8, match_lines: [7] }),
		]);
	});

	it("只省略 declaration 范围内的重复命中，不吞掉 body 中的同词命中", async () => {
		await seed("declaration-hit.ts", [
			"export function needle() {",
			"  return needle();",
			"}",
		].join("\n"));
		const result = await grep("needle");
		expect(firstRegion(result)).toMatchObject({
			declaration: "export function needle()",
			match_lines: [1, 2],
			display_lines: [expect.objectContaining({ line: 2, text: "  return needle();" })],
		});
		const output = formatCompactGrepResult(result);
		expect(output).not.toContain("export function needle() {");
		expect(output).toContain("  2:   return needle();");
	});

	it.each([
		{
			name: "方法", query: "MethodNeedle", kind: "method", symbol: "Service.run", line: 3,
			content: "export class Service {\n  run() {\n    return 'MethodNeedle';\n  }\n}\n",
		},
		{
			name: "类声明", query: "ClassNeedle", kind: "class", symbol: "ClassNeedle", line: 1,
			content: "export class ClassNeedle {\n  run() { return true; }\n}\n",
		},
		{
			name: "变量声明", query: "DeclarationNeedle", kind: "declaration", symbol: "declaration", line: 1,
			content: "export const declaration = 'DeclarationNeedle';\n",
		},
	] as const)("regex 将命中映射到最小 enclosing $name", async ({ query, kind, symbol, line, content }) => {
		await seed("region.ts", content);
		expect(firstRegion(await grep(query))).toMatchObject({ kind, symbol, query_match: "verified", match_lines: [line] });
	});

	it.each([
		["TopCommentNeedle", "// TopCommentNeedle"],
		["ImportNeedle", "import { ImportNeedle } from './dependency';"],
		["TopBodyNeedle", "console.log('TopBodyNeedle');"],
	] as const)("AST 外正文 %s 安全降级为 verified 文本行", async (query, firstLine) => {
		await seed("outside.ts", `${firstLine}\nexport const value = true;\n`);
		expect(firstRegion(await grep(query))).toMatchObject({ kind: "text", query_match: "verified", match_lines: [1] });
	});

	it("代码文件超过解析上限时仍返回真实命中行", async () => {
		await useConfig({ grep_ast_max_file_bytes: 1024 });
		await seed("large-region.ts", `export function largeRegion() {\n  return '${"padding".repeat(180)} ParseBytesNeedle';\n}\n`);
		const result = await grep("ParseBytesNeedle");
		expect(firstRegion(result)).toMatchObject({ path: "large-region.ts", kind: "text", match_lines: [2] });
		expect(result.stats.parsed_files).toBe(0);
		expect(result.stats.ast_skipped_oversized_files).toBe(1);
		expect(firstRegion(result).display_lines?.[0]?.text).toContain("ParseBytesNeedle");
		expect(result.truncated_by).toEqual([]);
	});

	it("带 BOM 和 emoji 的源码仍能定位命中函数", async () => {
		await seed("utf8.ts", Buffer.concat([
			Buffer.from([0xef, 0xbb, 0xbf]),
			Buffer.from("export function utf8() { return '😀 Utf8RegionNeedle'; }\n"),
		]));
		const result = await grep("Utf8RegionNeedle");
		expect(firstRegion(result)).toMatchObject({ kind: "function", symbol: "utf8", match_lines: [1] });
	});

	it.each([
		["CRLF", "export function newline() {\r\n  return 'RegionNewlineNeedle';\r\n}\r\n", "function"],
		["CR", "export function newline() {\r  return 'RegionNewlineNeedle';\r}\r", "text"],
	] as const)("regionizer 对 %s 保持 logical match line，不能安全解析时降级", async (_name, content, kind) => {
		await seed("newline.ts", content);
		const result = await grep("RegionNewlineNeedle");
		expect(firstRegion(result)).toMatchObject({ kind, match_lines: [2], query_match: "verified" });
	});
});
