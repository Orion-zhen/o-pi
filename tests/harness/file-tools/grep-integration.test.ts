import { chmod, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { countTextTokensSync } from "../../../src/harness/token-counter/count.ts";
import { formatCompactGrepResult } from "../../../src/harness/file-tools/grep/presenter.ts";
import { grepWorkspaceFiles } from "../../helpers/grep-tool.ts";
import { clearGrepTestRuntime as clearGrepIndex } from "../../helpers/grep-tool.ts";
import { expectFailure } from "./result-fixtures.ts";
import {
	createGrepTestContext,
	expectGrepSuccess,
	firstRegion,
	writeConfig,
} from "./grep-fixtures.ts";

const testContext = createGrepTestContext();

describe("grep integration", () => {
	it.skipIf(process.platform === "win32")("缓存过的普通文件变为受阻符号链接后，不返回旧正文或目标正文", async () => {
		const cached = path.join(testContext.workspace, "cached.ts");
		await writeFile(cached, "export const cachedNeedle = 1;\n");
		const secret = path.join(testContext.workspace, "secret.ts");
		await writeFile(secret, "export const secretNeedle = 2;\n");
		const config = path.join(testContext.outside, "symlink-cache.jsonc");
		await writeFile(config, JSON.stringify({ blocked_path: ["secret.ts"] }));
		process.env.PI_FILE_TOOLS_CONFIG = config;
		const search = (query: string) => grepWorkspaceFiles(testContext.workspace, { query, path: ["cached.ts"] });
		expect(firstRegion(expectGrepSuccess(await search("cachedNeedle")))).toMatchObject({ path: "cached.ts" });
		await rm(cached);
		await symlink(secret, cached);
		for (const query of ["cachedNeedle", "secretNeedle"]) {
			expect(await search(query)).toMatchObject({ status: "failed", error: { code: "PROTECTED_PATH" } });
		}
	});

	it("文件修改、删除、重命名和 ignore 变化会更新索引", async () => {
		await writeFile(path.join(testContext.workspace, "a.ts"), "export function oldName() {}\n");
		expect(firstRegion(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "oldName" }))).symbol).toBe("oldName");
		await writeFile(path.join(testContext.workspace, "a.ts"), "export function newName() {}\n");
		expect(firstRegion(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "newName" }))).symbol).toBe("newName");
		await rename(path.join(testContext.workspace, "a.ts"), path.join(testContext.workspace, "renamed.ts"));
		expect(firstRegion(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "newName" })))).toMatchObject({ path: "renamed.ts" });
		await rm(path.join(testContext.workspace, "renamed.ts"));
		expect(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "newName" })).regions).toHaveLength(0);
		await writeFile(path.join(testContext.workspace, "ignored.ts"), "export function hiddenNeedle() {}\n");
		expect(firstRegion(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "hiddenNeedle" }))).path).toBe("ignored.ts");
		await writeFile(path.join(testContext.workspace, ".piignore"), "ignored.ts\n");
		expect(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "hiddenNeedle" })).regions).toHaveLength(0);
	});

	it("显式 grep 允许读取 soft ignored 文件和目录内容", async () => {
		await writeFile(path.join(testContext.workspace, ".piignore"), "ignored.ts\nignored-dir/\n");
		await mkdir(path.join(testContext.workspace, "ignored-dir"));
		await writeFile(path.join(testContext.workspace, "ignored.ts"), "export function hiddenFileNeedle() {}\n");
		await writeFile(path.join(testContext.workspace, "ignored-dir", "secret.ts"), "export function hiddenDirNeedle() {}\n");

		expect(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "hiddenFileNeedle" })).regions).toHaveLength(0);
		expect(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "hiddenDirNeedle" })).regions).toHaveLength(0);
		expect(firstRegion(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { path: ["ignored.ts"], query: "hiddenFileNeedle" })))).toMatchObject({
			path: "ignored.ts",
			symbol: "hiddenFileNeedle",
		});
		expect(firstRegion(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { path: ["ignored-dir"], query: "hiddenDirNeedle" })))).toMatchObject({
			path: "ignored-dir/secret.ts",
			symbol: "hiddenDirNeedle",
		});
	});

	it("修改代码后再搜索，展示新文件中的匹配行", async () => {
		await writeFile(path.join(testContext.workspace, "target.ts"), "export function targetNeedle() {\n  return 42;\n}\n");
		const first = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "return 42" }));
		expect(firstRegion(first).display_lines?.[0]?.text).toContain("return 42");

		await writeFile(path.join(testContext.workspace, "target.ts"), "export function targetNeedle() {\n  return 84;\n}\n");
		const second = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "return 84" }));
		expect(firstRegion(second).display_lines?.[0]?.text).toContain("return 84");
		expect(firstRegion(second).display_lines?.[0]?.text).not.toContain("return 42");
	});

	it("不解释关系语言，只按正文或 related 证据返回", async () => {
		await writeFile(path.join(testContext.workspace, "service.ts"), "export function login() { return true; }\n");
		await writeFile(path.join(testContext.workspace, "route.ts"), "export function handleRequest() { return login(); }\n");

		const explicit = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "callers of login" }));
		expect(explicit.regions).toEqual([]);
		const ordinary = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "login" }));
		expect(ordinary.regions.every((region) => region.query_match === "verified")).toBe(true);
	});

	it("自然语言 lexical 要求多词覆盖，部分词项不产生候选", async () => {
		await mkdir(path.join(testContext.workspace, "session"));
		await writeFile(path.join(testContext.workspace, "session", "common.ts"), "export const data = true;\n");
		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "data retry policy" }));
		expect(result.regions).toEqual([]);
	});

	it("unsupported language 安全退化到文本行", async () => {
		await writeFile(path.join(testContext.workspace, "notes.conf"), "section=true\nfatal authentication error\n");
		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "fatal authentication error" }));
		expect(firstRegion(result)).toMatchObject({ path: "notes.conf", kind: "text", display_lines: [expect.objectContaining({ type: "match" })] });

		const auto = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "authentication error" }));
		expect(firstRegion(auto)).toMatchObject({ path: "notes.conf", kind: "text", matched_by: ["regex"] });
		const warmLexical = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "fatal error" }));
		expect(firstRegion(warmLexical)).toMatchObject({ path: "notes.conf", kind: "text", matched_by: ["lexical"] });
	});

	it("超长无换行文件通过分段扫描召回末尾匹配", async () => {
		const query = "LongSingleLineNeedle";
		await writeFile(path.join(testContext.workspace, "single-line.txt"), `${"x".repeat(2 * 1024 * 1024)}${query}`);

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, {
			path: ["single-line.txt"],
			query,
		}));

		expect(firstRegion(result)).toMatchObject({ path: "single-line.txt", start_line: 1, end_line: 1 });
	});

	it("binary、invalid UTF-8、无正文大小上限、blocked path 和 symlink 行为保持", async () => {
		await writeFile(path.join(testContext.workspace, "ok.txt"), "needle\n");
		await writeFile(path.join(testContext.workspace, "binary.bin"), Buffer.from([0, 1, 2]));
		await writeFile(path.join(testContext.workspace, "bad.txt"), Buffer.from([0xc3, 0x28]));
		await writeFile(path.join(testContext.workspace, "large.txt"), `${"x".repeat(5000)}needle\n`);
		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "needle" }));
		expect(result.stats.skipped_files).toMatchObject({ binary: 1, invalid_utf8: 1 });
		expect(result.stats.searched_files).toBe(2);
		expect(await grepWorkspaceFiles(testContext.workspace, { path: ["binary.bin"], query: "needle" }))
			.toMatchObject({ status: "failed", error: { code: "BINARY_FILE_UNSUPPORTED" } });
		expect(await grepWorkspaceFiles(testContext.workspace, { path: ["bad.txt"], query: "needle" }))
			.toMatchObject({ status: "failed", error: { code: "ENCODING_UNSUPPORTED" } });
		expect(await grepWorkspaceFiles(testContext.workspace, { path: ["large.txt"], query: "needle" }))
			.toMatchObject({ status: "success", stats: { searched_files: 1 } });
		const partial = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, {
			path: ["bad.txt", "ok.txt"],
			query: "needle",
					}));
		expect(partial.regions.map((region) => region.path)).toEqual(["ok.txt"]);
		expect(partial.scope_errors).toMatchObject([{ path: "bad.txt", error: { code: "ENCODING_UNSUPPORTED" } }]);
		await mkdir(path.join(testContext.workspace, ".git"));
		await writeFile(path.join(testContext.workspace, ".git", "config"), "needle\n");
		expect(await grepWorkspaceFiles(testContext.workspace, { path: [".git/config"], query: "needle" })).toMatchObject({ status: "failed", error: { code: "PROTECTED_PATH" } });
		await writeFile(path.join(testContext.outside, "secret.txt"), "needle\n");
		try {
			await symlink(path.join(testContext.outside, "secret.txt"), path.join(testContext.workspace, "link.txt"));
		} catch {
			return;
		}
		expect(firstRegion(expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { path: ["link.txt"], query: "needle" })))).toMatchObject({
			path: "link.txt",
		});
		const configPath = path.join(testContext.outside, "blocked-realpath.jsonc");
		await writeConfig(configPath);
		const raw = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
		raw.blocked_path = [`${testContext.outside}/`];
		await writeFile(configPath, JSON.stringify(raw, null, 2));
		process.env.PI_FILE_TOOLS_CONFIG = configPath;
		clearGrepIndex();
		expectFailure(await grepWorkspaceFiles(testContext.workspace, { path: ["link.txt"], query: "needle" }), { code: "PROTECTED_PATH" });
	});

	it.skipIf(process.platform === "win32")("递归搜索跳过局部权限失败", async () => {
		await writeFile(path.join(testContext.workspace, "ok.txt"), "needle\n");
		await mkdir(path.join(testContext.workspace, "locked"));
		await writeFile(path.join(testContext.workspace, "locked", "secret.txt"), "needle\n");
		await chmod(path.join(testContext.workspace, "locked"), 0o000);
		try {
			const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "needle" }));
			expect(result.stats.skipped_files).toMatchObject({ access_denied: 1 });
		} finally {
			await chmod(path.join(testContext.workspace, "locked"), 0o700);
		}
	});

	it("AbortSignal、稳定排序和零结果", async () => {
		await writeFile(path.join(testContext.workspace, "b.ts"), "export function betaSearch() {}\n");
		await writeFile(path.join(testContext.workspace, "a.ts"), "export function alphaSearch() {}\n");
		const first = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "Search" }));
		const second = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "Search" }));
		expect(first.regions.map((region) => region.path)).toEqual(second.regions.map((region) => region.path));
		const zero = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "alpha missing" }));
		expect(zero.regions).toHaveLength(0);
		const controller = new AbortController();
		controller.abort();
		expect(await grepWorkspaceFiles(testContext.workspace, { query: "Search" }, controller.signal)).toMatchObject({ status: "failed", error: { code: "OPERATION_ABORTED" } });
	});

	it("symbol typo 没有 LSP 或词项证据时返回空 related 集合", async () => {
		await writeFile(path.join(testContext.workspace, "auth.ts"), "export function authenticate() { return true; }\n");

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "authentcate" }));

		expect(result.regions).toEqual([]);
		expect(result.stats.parsed_files).toBe(1);
	});

	it.each(["MissingNeedle", "Missing\\d+"])("query=%s 零命中返回扫描范围和可执行下一步", async (query) => {
		await writeFile(path.join(testContext.workspace, "auth.ts"), "export function authenticateUser() { return true; }\n");

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query }));

		expect(result.regions).toEqual([]);
		expect(result.stats.searched_files).toBe(1);
	});

	it("共享索引构建时单个调用取消不影响其他调用", async () => {
		for (let index = 0; index < 60; index += 1) {
			await writeFile(path.join(testContext.workspace, `module-${index}.ts`), `export function symbol${index}() { return ${index}; }\n`);
		}
		await writeFile(path.join(testContext.workspace, "target.ts"), "export function sharedTarget() { return true; }\n");
		const controller = new AbortController();
		const aborted = grepWorkspaceFiles(testContext.workspace, { query: "sharedTarget" }, controller.signal);
		const completed = grepWorkspaceFiles(testContext.workspace, { query: "sharedTarget" });
		setImmediate(() => controller.abort());

		expect(await aborted).toMatchObject({ status: "failed", error: { code: "OPERATION_ABORTED" } });
		expect(firstRegion(expectGrepSuccess(await completed)).symbol).toBe("sharedTarget");
	});

	it("统一链路在大量 anchor-only 文件中只解析正文命中", async () => {
		for (let index = 0; index < 56; index += 1) {
			await writeFile(path.join(testContext.workspace, `low-${index}.ts`), `export function low${index}() { return 'semantic loader'; }\n`);
		}
		await writeFile(
			path.join(testContext.workspace, "target.ts"),
			"export function retryPolicy() { return 'semantic loader retry policy'; }\n",
		);

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "semantic loader retry policy" }));

		expect(result.stats).toMatchObject({ searched_files: 57, parsed_files: 1 });
		expect(result.stats.ast_skipped_oversized_files).toBe(0);
		expect(result.regions).toEqual(expect.arrayContaining([expect.objectContaining({ path: "target.ts", symbol: "retryPolicy" })]));
	});

	it("超大 scope 的 regex 不受文件数量限制", async () => {
		for (let index = 0; index < 52; index += 1) {
			await writeFile(path.join(testContext.workspace, `filler-${index}.ts`), `export const filler${index} = ${index};\n`);
		}
		await writeFile(path.join(testContext.workspace, "z-target.ts"), "export const target = 'StrictNeedle';\n");

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "StrictNeedle" }));

		expect(result.truncated_by).toEqual([]);
		expect(firstRegion(result).path).toBe("z-target.ts");
	});

	it("大代码文件跳过 Tree-sitter 但保留完整文本召回并记录内部观测", async () => {
		await testContext.useConfig({ grep_ast_max_file_bytes: 1024 }, "semantic-parse-bytes");
		for (let index = 0; index < 48; index += 1) {
			await writeFile(path.join(testContext.workspace, `small-${index}.ts`), `export const small${index} = ${index};\n`);
		}
		await writeFile(
			path.join(testContext.workspace, "generated.ts"),
			`${"const padding = 1;\n".repeat(80)}export const generated = 'oversized semantic phrase';\n`,
		);

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "oversized semantic phrase" }));

		expect(result.truncated_by).toEqual([]);
		expect(result.stats.ast_skipped_oversized_files).toBe(1);
		expect(firstRegion(result)).toMatchObject({ path: "generated.ts", kind: "text" });
		expect(firstRegion(result).display_lines?.[0]?.text).toContain("oversized semantic phrase");
	});

	it("多个 scope 按 union 合并并共享输出结果", async () => {
		await mkdir(path.join(testContext.workspace, "src"), { recursive: true });
		await mkdir(path.join(testContext.workspace, "tests"), { recursive: true });
		await writeFile(path.join(testContext.workspace, "src", "a.ts"), "const needle = 1;\n");
		await writeFile(path.join(testContext.workspace, "tests", "b.ts"), "const needle = 2;\n");

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, {
			query: "needle",
			path: ["src", "tests"],
					}));
		expect(result.paths).toEqual(["src", "tests"]);
		expect(result.regions.map((region) => region.path)).toEqual(["src/a.ts", "tests/b.ts"]);
		const output = formatCompactGrepResult(result);
		expect(output).toContain("\n  needle = 1");
		expect(output).not.toContain("declaration:");
	});

	it("嵌套和重复 scope 不产生重复区域", async () => {
		await mkdir(path.join(testContext.workspace, "src", "lib"), { recursive: true });
		await writeFile(path.join(testContext.workspace, "src", "lib", "a.ts"), "const nestedNeedle = true;\n");
		await writeFile(path.join(testContext.workspace, "src", "b.ts"), "const nestedNeedle = false;\n");

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, {
			query: "nestedNeedle",
			path: ["src/lib", "src", "src"],
					}));
		expect(result.paths).toEqual(["src/lib", "src"]);
		expect(new Set(result.regions.map((region) => region.path)).size).toBe(result.regions.length);
	});

	it("一个 scope 失败时保留结果并在模型输出中标注错误", async () => {
		await mkdir(path.join(testContext.workspace, "src"), { recursive: true });
		await writeFile(path.join(testContext.workspace, "src", "available.ts"), "const partialNeedle = true;\n");

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, {
			query: "partialNeedle",
			path: ["src", "missing"],
					}));
		expect(result.scope_errors).toMatchObject([{ path: "missing", error: { code: "PATH_NOT_FOUND" } }]);
		expect(formatCompactGrepResult(result)).toContain("partial; scope_errors=missing:PATH_NOT_FOUND");
	});

	it("所有路径都不可搜索时报告缺失文件和编码错误", async () => {
		await writeFile(path.join(testContext.workspace, "invalid.txt"), Buffer.from([0xff]));
		const result = await grepWorkspaceFiles(testContext.workspace, { query: "needle", path: ["invalid.txt", "missing"] });
		expect(result).toMatchObject({ status: "failed", error: { code: "PATH_NOT_FOUND", details: { scope_errors: [
			{ path: "missing", error: { code: "PATH_NOT_FOUND" } },
			{ path: "invalid.txt", error: { code: "ENCODING_UNSUPPORTED" } },
		] } } });
	});

	it("glob 未命中的目录项计入共享预算，显式文件不消耗目录预算", async () => {
		await testContext.useConfig({ grep_max_entries: 2 });
		const workspace = testContext.workspace;
		await mkdir(path.join(workspace, "first"));
		await mkdir(path.join(workspace, "second"));
		for (const file of ["direct.txt", "first/a.md", "first/b.md", "second/keep.txt"]) {
			await writeFile(path.join(workspace, file), "needle\n");
		}
		const result = expectGrepSuccess(await grepWorkspaceFiles(workspace, {
			query: "needle", glob: "*.txt", path: ["direct.txt", "first", "second"],
		}));
		expect(result.regions.map(region => region.path)).toEqual(["direct.txt"]);
		expect(result.stats).toMatchObject({ traversed_entries: 2, searched_files: 1 });
		expect(result.truncated_by).toEqual(["entry_limit"]);
		expect(result.navigation?.incomplete).toEqual(["second"]);
	});

	it("多个 scope 共享 grep 结果限制", async () => {
		await testContext.useConfig({ grep_result_limit: 2 }, "multi-scope-limit");
		await mkdir(path.join(testContext.workspace, "src"), { recursive: true });
		await mkdir(path.join(testContext.workspace, "tests"), { recursive: true });
		for (const [directory, name] of [["src", "a.ts"], ["src", "b.ts"], ["tests", "c.ts"], ["tests", "d.ts"]] as const) {
			await writeFile(path.join(testContext.workspace, directory, name), "const limitedNeedle = true;\n");
		}

		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, {
			query: "limitedNeedle",
			path: ["src", "tests"],
					}));
		expect(result.total_candidates).toBe(4);
		expect(result.returned_regions).toBe(2);
		expect(result.truncated_by).toContain("result_limit");
		expect(formatCompactGrepResult(result)).toContain('<grep truncated="result_limit">');
	});

	it("输出超过旧 token budget 时仍只按结果条数限制", async () => {
		await testContext.useConfig({ grep_result_limit: 10 }, "result-limit");
		for (let index = 0; index < 10; index += 1) {
			await writeFile(
				path.join(testContext.workspace, `module-${index}.ts`),
				`export function importantNeedle${index}(value: string): string { return value + "needle"; }\n`,
			);
		}
		const result = expectGrepSuccess(await grepWorkspaceFiles(testContext.workspace, { query: "needle" }));
		expect(result.returned_regions).toBe(10);
		expect(result.truncated_by).toEqual([]);
		expect(result.regions.every((region) => !("content" in region) && !("detail" in region))).toBe(true);
		expect(result.regions.flatMap((region) => region.display_lines ?? []).every((line) => [...line.text].length <= 240)).toBe(true);
		expect(countTextTokensSync(formatCompactGrepResult(result)).tokens).toBeGreaterThan(260);
	});
});
