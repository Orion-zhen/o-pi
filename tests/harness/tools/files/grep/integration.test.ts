import { chmod, rename, rm, symlink, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import { formatCompactGrepResult } from "../../../../../src/harness/tools/files/grep/presenter.ts";
import { expectFailure, expectSuccess } from "../result-fixtures.ts";
import { createGrepTestContext, firstRegion } from "./fixtures.ts";

const { file, external, seed, useConfig, saveConfig, search, grep } = createGrepTestContext();

describe("grep integration", () => {
	it.skipIf(process.platform === "win32")("缓存过的普通文件变为受阻符号链接后，不返回旧正文或目标正文", async () => {
		const cached = await seed("cached.ts", "export const cachedNeedle = 1;\n");
		const secret = await seed("secret.ts", "export const secretNeedle = 2;\n");
		await saveConfig({ blocked_path: ["secret.ts"] });
		const path = ["cached.ts"];
		expect(firstRegion(await grep("cachedNeedle", { path }))).toMatchObject({ path: "cached.ts" });
		await rm(cached);
		await symlink(secret, cached);
		for (const query of ["cachedNeedle", "secretNeedle"]) {
			expectFailure(await search({ query, path }), "PROTECTED_PATH");
		}
	});

	it("文件修改、删除、重命名和 ignore 变化会更新索引", async () => {
		await seed("a.ts", "export function oldName() {}\n");
		expect(firstRegion(await grep("oldName")).symbol).toBe("oldName");
		await seed("a.ts", "export function newName() {}\n");
		expect(firstRegion(await grep("newName")).symbol).toBe("newName");
		await rename(file("a.ts"), file("renamed.ts"));
		expect(firstRegion(await grep("newName"))).toMatchObject({ path: "renamed.ts" });
		await rm(file("renamed.ts"));
		expect((await grep("newName")).regions).toHaveLength(0);
		await seed("ignored.ts", "export function hiddenNeedle() {}\n");
		expect(firstRegion(await grep("hiddenNeedle")).path).toBe("ignored.ts");
		await seed(".piignore", "ignored.ts\n");
		expect((await grep("hiddenNeedle")).regions).toHaveLength(0);
	});

	it("显式 grep 允许读取 soft ignored 文件和目录内容", async () => {
		await seed(".piignore", "ignored.ts\nignored-dir/\n");
		await seed("ignored.ts", "export function hiddenFileNeedle() {}\n");
		await seed("ignored-dir/secret.ts", "export function hiddenDirNeedle() {}\n");

		const cases = [
			{ symbol: "hiddenFileNeedle", scope: "ignored.ts", path: "ignored.ts" },
			{ symbol: "hiddenDirNeedle", scope: "ignored-dir", path: "ignored-dir/secret.ts" },
		];
		for (const { symbol } of cases) expect((await grep(symbol)).regions).toHaveLength(0);
		for (const { symbol, scope, path } of cases) {
			expect(firstRegion(await grep(symbol, { path: [scope] }))).toMatchObject({ path, symbol });
		}
	});

	it("修改代码后再搜索，展示新文件中的匹配行", async () => {
		await seed("target.ts", "export function targetNeedle() {\n  return 42;\n}\n");
		const first = await grep("return 42");
		expect(firstRegion(first).display_lines?.[0]?.text).toContain("return 42");

		await seed("target.ts", "export function targetNeedle() {\n  return 84;\n}\n");
		const second = await grep("return 84");
		expect(firstRegion(second).display_lines?.[0]?.text).toContain("return 84");
		expect(firstRegion(second).display_lines?.[0]?.text).not.toContain("return 42");
	});

	it("不解释关系语言，只按正文或 related 证据返回", async () => {
		await seed("service.ts", "export function login() { return true; }\n");
		await seed("route.ts", "export function handleRequest() { return login(); }\n");

		const explicit = await grep("callers of login");
		expect(explicit.regions).toEqual([]);
	});

	it("自然语言 lexical 要求多词覆盖，部分词项不产生候选", async () => {
		await seed("session/common.ts", "export const data = true;\n");
		const result = await grep("data retry policy");
		expect(result.regions).toEqual([]);
	});

	it("超长无换行文件通过分段扫描召回末尾匹配", async () => {
		const query = "LongSingleLineNeedle";
		await seed("single-line.txt", `${"x".repeat(2 * 1024 * 1024)}${query}`);
		const result = await grep(query, { path: ["single-line.txt"] });
		expect(firstRegion(result)).toMatchObject({ path: "single-line.txt", start_line: 1, end_line: 1 });
	});

	it("binary、invalid UTF-8、无正文大小上限、blocked path 和 symlink 行为保持", async () => {
		await seed("ok.txt", "needle\n");
		await seed("binary.bin", Buffer.from([0, 1, 2]));
		await seed("bad.txt", Buffer.from([0xc3, 0x28]));
		await seed("large.txt", `${"x".repeat(5000)}needle\n`);
		const result = await grep("needle");
		expect(result.stats.skipped_files).toMatchObject({ binary: 1, invalid_utf8: 1 });
		expect(result.stats.searched_files).toBe(2);
		const inFile = (name: string) => search({ path: [name], query: "needle" });
		expectFailure(await inFile("binary.bin"), "BINARY_FILE_UNSUPPORTED");
		expectFailure(await inFile("bad.txt"), "ENCODING_UNSUPPORTED");
		expect(await inFile("large.txt")).toMatchObject({ status: "success", stats: { searched_files: 1 } });
		const partial = await grep("needle", { path: ["bad.txt", "ok.txt"] });
		expect(partial.regions.map((region) => region.path)).toEqual(["ok.txt"]);
		expect(partial.scope_errors).toMatchObject([{ path: "bad.txt", error: { code: "ENCODING_UNSUPPORTED" } }]);
		await seed(".git/config", "needle\n");
		expectFailure(await inFile(".git/config"), "PROTECTED_PATH");
		await writeFile(external("secret.txt"), "needle\n");
		try {
			await symlink(external("secret.txt"), file("link.txt"));
		} catch {
			return;
		}
		expect(firstRegion(expectSuccess(await inFile("link.txt")))).toMatchObject({ path: "link.txt" });
		await useConfig({}, [`${external()}/`]);
		expectFailure(await inFile("link.txt"), "PROTECTED_PATH");
	});

	it.skipIf(process.platform === "win32")("递归搜索跳过局部权限失败", async () => {
		await seed("ok.txt", "needle\n");
		await seed("locked/secret.txt", "needle\n");
		await chmod(file("locked"), 0o000);
		try {
			const result = await grep("needle");
			expect(result.stats.skipped_files).toMatchObject({ access_denied: 1 });
		} finally {
			await chmod(file("locked"), 0o700);
		}
	});

	it("重复搜索排序稳定，已取消的调用不返回缓存结果", async () => {
		await seed("b.ts", "export function betaSearch() {}\n");
		await seed("a.ts", "export function alphaSearch() {}\n");
		const first = await grep("Search");
		const second = await grep("Search");
		expect(first.regions).toHaveLength(2);
		expect(second.regions).toEqual(first.regions);
		expectFailure(await search({ query: "Search" }, AbortSignal.abort()), "OPERATION_ABORTED");
	});

	it("符号拼错且无相关证据时，返回扫描范围和下一步建议", async () => {
		await seed("auth.ts", "export function authenticate() { return true; }\n");
		const result = await grep("authentcate");
		expect(result.regions).toEqual([]);
		expect(formatCompactGrepResult(result)).toContain("none\nsearched=1; skipped=0\nnext: refine query/path/glob");
	});

	it("共享索引构建时单个调用取消不影响其他调用", async () => {
		for (let index = 0; index < 60; index += 1) {
			await seed(`module-${index}.ts`, `export function symbol${index}() { return ${index}; }\n`);
		}
		await seed("target.ts", "export function sharedTarget() { return true; }\n");
		const controller = new AbortController();
		const aborted = search({ query: "sharedTarget" }, controller.signal);
		const completed = search({ query: "sharedTarget" });
		setImmediate(() => controller.abort());

		expect(await aborted).toMatchObject({ status: "failed", error: { code: "OPERATION_ABORTED" } });
		expect(firstRegion(expectSuccess(await completed)).symbol).toBe("sharedTarget");
	});

	it("统一链路在大量 anchor-only 文件中只解析正文命中", async () => {
		for (let index = 0; index < 56; index += 1) {
			await seed(`low-${index}.ts`, `export function low${index}() { return 'semantic loader'; }\n`);
		}
		for (const name of ["first", "last"]) await seed(`z-${name}.ts`, `export function ${name}() { return 'semantic loader retry policy'; }\n`);
		const result = await grep("semantic loader retry policy");
		expect(result.stats).toMatchObject({ searched_files: 58, parsed_files: 2 });
		expect(result.truncated_by).toEqual([]);
		expect(result.regions.map(region => region.symbol).sort()).toEqual(["first", "last"]);
	});

	it("多个 scope 按 union 合并并共享输出结果", async () => {
		await seed("src/a.ts", "const needle = 1;\n");
		await seed("tests/b.ts", "const needle = 2;\n");

		const result = await grep("needle", { path: ["src", "tests"] });
		expect(result.paths).toEqual(["src", "tests"]);
		expect(result.regions.map((region) => region.path)).toEqual(["src/a.ts", "tests/b.ts"]);
		const output = formatCompactGrepResult(result);
		expect(output).toContain("\n  needle = 1");
		expect(output).not.toContain("declaration:");
	});

	it("嵌套和重复 scope 不产生重复区域", async () => {
		await seed("src/lib/a.ts", "const nestedNeedle = true;\n");
		await seed("src/b.ts", "const nestedNeedle = false;\n");

		const result = await grep("nestedNeedle", { path: ["src/lib", "src", "src"] });
		expect(result.paths).toEqual(["src/lib", "src"]);
		expect(result.regions.map(region => region.path).sort()).toEqual(["src/b.ts", "src/lib/a.ts"]);
	});

	it("所有路径都不可搜索时报告缺失文件和编码错误", async () => {
		await seed("invalid.txt", Buffer.from([0xff]));
		const result = await search({ query: "needle", path: ["invalid.txt", "missing"] });
		expect(result).toMatchObject({ status: "failed", error: { code: "PATH_NOT_FOUND", details: { scope_errors: [
			{ path: "missing", error: { code: "PATH_NOT_FOUND" } },
			{ path: "invalid.txt", error: { code: "ENCODING_UNSUPPORTED" } },
		] } } });
	});

	it("glob 未命中的目录项计入共享预算，显式文件不消耗目录预算", async () => {
		await useConfig({ grep_max_entries: 2 });
		for (const path of ["direct.txt", "first/a.md", "first/b.md", "second/keep.txt"]) await seed(path, "needle\n");
		const result = await grep("needle", { glob: "*.txt", path: ["direct.txt", "first", "second"] });
		expect(result.regions.map(region => region.path)).toEqual(["direct.txt"]);
		expect(result.stats).toMatchObject({ traversed_entries: 2, searched_files: 1 });
		expect(result.truncated_by).toEqual(["entry_limit"]);
		expect(result.navigation?.incomplete).toEqual(["second"]);
	});

	it("多个 scope 共享 grep 结果限制", async () => {
		await useConfig({ grep_result_limit: 2 });
		for (const path of ["src/a.ts", "src/b.ts", "tests/c.ts", "tests/d.ts"]) await seed(path, "const limitedNeedle = true;\n");

		const path = ["src", "tests"];
		const result = await grep("limitedNeedle", { path });
		expect(result.total_candidates).toBe(4);
		expect(result.returned_regions).toBe(2);
		expect(result.truncated_by).toContain("result_limit");
		expect(formatCompactGrepResult(result)).toContain('<grep truncated="result_limit">');
		await useConfig({ grep_result_limit: 4 });
		expect(await grep("limitedNeedle", { path })).toMatchObject({ returned_regions: 4, truncated_by: [] });
	});
});
