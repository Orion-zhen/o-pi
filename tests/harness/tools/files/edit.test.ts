import { readFile } from "node:fs/promises";
import { assert, describe, expect, it } from "vitest";

import type { EditReplacement } from "../../../../src/harness/tools/files/edit/types.ts";
import { formatErrorModelResult } from "../../../../src/harness/tools/files/output/model-output.ts";
import { createCrudTestContext } from "./crud-fixtures.ts";
import { expectFailure, expectSuccess } from "./result-fixtures.ts";

const { edit, file, read, seed, seedRead, text, useConfig } = createCrudTestContext();
const replacement = { old: "old", new: "new" };
const guidance = { message: expect.any(String), next: expect.any(String) };

async function prepare(path: string, content: string) {
	const before = await seedRead(path, content);
	if (!("version" in before)) throw new Error("read failed");
	const apply = (...edits: EditReplacement[]) => edit({ path, edits });
	return {
		apply, version: before.version,
		contents: () => text(path),
		async retry({ old, new: next }: EditReplacement) {
			expect(await apply({ old, new: next })).toMatchObject({ status: "applied", replacements: 1 });
		},
	};
}

describe("edit", () => {
	it("一次报告缺失、歧义和重叠错误，不写入", async () => {
		const original = "same\nsame\nalpha beta\nvalid\n";
		const { apply, contents } = await prepare("batch.txt", original);
		const result = expectFailure(await apply(
			{ old: "absent", new: "x" },
			{ old: "same", new: "y" },
			{ old: "alpha beta", new: "z" },
			{ old: "beta", new: "w" },
			{ old: "valid", new: "changed" },
		), "EDIT_VALIDATION_FAILED");
		expect(result.error.errors).toMatchObject([
			{ code: "OLD_TEXT_NOT_FOUND", edit_index: 0 },
			{ code: "OLD_TEXT_NOT_UNIQUE", edit_index: 1 },
			{ code: "OVERLAPPING_REPLACEMENTS", edit_index: 3 },
		]);
		const output = formatErrorModelResult(result);
		for (const index of [0, 1, 2, 3]) expect(output).toContain(`edits[${index}]`);
		expect(await contents()).toBe(original);
		expect(await apply(
			{ old: "same\nsame", new: "one\ntwo" },
			{ old: "alpha beta", new: "alpha gamma" },
			{ old: "valid", new: "changed" },
		)).toMatchObject({ status: "applied", replacements: 3 });
		expect(await contents()).toBe("one\ntwo\nalpha gamma\nchanged\n");
	});

	it.each([
		{
			name: "为每个歧义错误列出所有匹配位置", path: "budget.txt", source: "first first\nsecond second\n",
			edits: [{ old: "first", new: "1" }, { old: "second", new: "2" }],
			details: [{ matches: 2 }, { matches: 2 }], lines: 4,
		},
		{
			name: "为每个格式漂移错误列出原文候选", path: "format-budget.txt", source: "const  a = 1;\nconst  b = 2;\n",
			edits: [{ old: "const a = 1;", new: "a" }, { old: "const b = 2;", new: "b" }],
			details: ["const  a = 1;", "const  b = 2;"].map(old => ({ reason: "format_drift", candidates: [{ old }] })), lines: 2,
		},
	])("$name", async ({ path, source, edits, details, lines }) => {
		const { apply } = await prepare(path, source);
		const result = expectFailure(await apply(...edits), "EDIT_VALIDATION_FAILED");
		expect(result.error.errors.map(error => error.details)).toMatchObject(details);
		expect(formatErrorModelResult(result).match(/line \d+ old=/gu)).toHaveLength(lines);
	});

	it("一次报告全部替换错误", async () => {
		const { apply, contents } = await prepare("many-errors.txt", "unchanged");
		const edits = Array.from({ length: 12 }, (_, index) => ({ old: `missing_${index}`, new: "x" }));
		const result = expectFailure(await apply(...edits), "EDIT_VALIDATION_FAILED");
		expect(result.error.errors).toHaveLength(12);
		const output = formatErrorModelResult(result);
		expect(output.match(/edits\[\d+\]\.old/gu)).toHaveLength(12);
		expect(output.match(/next:/gu)).toHaveLength(1);
		expect(await contents()).toBe("unchanged");
	});

	it("要求目标文件存在且必须先 read", async () => {
		expectFailure(await edit({ path: "missing.txt", edits: [replacement] }), "FILE_NOT_FOUND");
		await seed("a.txt", "old\n");
		expectFailure(await edit({ path: "a.txt", edits: [replacement] }), {
			code: "READ_REQUIRED", path: "a.txt", next: expect.any(String),
		});
		expect(await text("a.txt")).toBe("old\n");
	});

	it("拒绝超过 edit 单文件上限的 snapshot 和提交内容，且不修改目标", async () => {
		await useConfig({ limits: { read_max_file_bytes: 2048, edit_max_file_bytes: 1024 } });
		for (const [path, original, next] of [
			["edit-large.txt", `old${"x".repeat(1022)}`, "new"],
			["edit-growing.txt", "old", "z".repeat(1025)],
			["edit-bom.txt", "\ufeffold", "界".repeat(340) + "ab"],
		] as const) {
			const { apply, contents } = await prepare(path, original);
			expectFailure(await apply({ old: "old", new: next }), { code: "OUTPUT_LIMIT_EXCEEDED", details: { limit: 1024, size: 1025 } });
			expect(await contents()).toBe(original);
		}
		const { apply, contents } = await prepare("edit-exact.txt", "old");
		const exact = "q".repeat(1024);
		expect(await apply({ old: "old", new: exact })).toMatchObject({ status: "applied", new_size_bytes: 1024 });
		expect(await contents()).toBe(exact);
	});

	it("一次调用可对同一文件做多个非重叠替换", async () => {
		const original = "one\ntwo\nthree\nfour\n";
		const expected = "one\nTWO\nthree\nFOUR\n";
		const { apply, contents, version } = await prepare("a.txt", original);
		const result = expectSuccess(await apply({ old: "two", new: "TWO" }, { old: "four", new: "FOUR" }));
		expect(result).toMatchObject({
			status: "applied", path: "a.txt", replacements: 2,
			old_version: version, old_size_bytes: Buffer.byteLength(original), new_size_bytes: Buffer.byteLength(expected),
		});
		expect(result.new_version).not.toBe(version);
		expect(await read({ path: "a.txt" })).toMatchObject({ version: result.new_version });
		expect(await contents()).toBe(expected);
		expect(result.diff).toContain("-2 two");
		expect(result.diff).toContain("+2 TWO");
		expect(result.firstChangedLine).toBe(2);
	});

	it("replace_all 替换所有匹配并按实际匹配数计数", async () => {
		const { apply, contents } = await prepare("a.txt", "same\nsame\nunique\n");
		const result = await apply({ old: "same", new: "changed", replace_all: true }, { old: "unique", new: "single" });
		expect(result).toMatchObject({ status: "applied", replacements: 3 });
		expect(await contents()).toBe("changed\nchanged\nsingle\n");
	});

	it("并发 edit 同一文件时串行读取和写入，不丢失修改", async () => {
		const { apply, contents } = await prepare("a.txt", "alpha beta\n");
		const results = await Promise.all([apply({ old: "alpha", new: "ALPHA" }), apply({ old: "beta", new: "BETA" })]);
		for (const result of results) expect(result).toMatchObject({ status: "applied", path: "a.txt" });
		expect(await contents()).toBe("ALPHA BETA\n");
	});

	it("同批 edit 不能将前一项刚写入的文本作为 old", async () => {
		const source = 'value.replace(/id/, "id");\n';
		const { apply, contents } = await prepare("a.js", source);
		const result = await apply({ old: '"id"', new: '"$&"' }, { old: '"$&"', new: '"[$&]"' });
		expectFailure(result, {
			code: "OLD_TEXT_NOT_FOUND", edit_index: 1, ...guidance,
			details: { reason: "dependent_edit", after_edit_index: 0 },
		});
		expect(await contents()).toBe(source);
	});

	it.each([
		{
			name: "CRLF、缩进、连续空白和行尾空格",
			file: "function run() {\r\n\treturn   value;  \r\n}\r\n",
			old: "function run() {\n  return value;\n}\n",
			candidate: "function run() {\r\n\treturn   value;  \r\n}\r\n",
		},
		{ name: "old 首部多一行", file: "before\ncore();\nafter\n", old: "missing context\ncore();\n", candidate: "core();\n" },
	])("为格式漂移返回唯一原文候选：$name", async ({ file, old, candidate }) => {
		const { apply, contents, retry } = await prepare("a.txt", file);
		const { error } = expectFailure(await apply({ old, new: "replacement" }), "OLD_TEXT_NOT_FOUND");
		expect(error).toMatchObject({
			...guidance, details: { reason: "format_drift", candidates: [{ line: expect.any(Number), old: candidate }] },
		});
		expect(await contents()).toBe(file);
		const first = error.details?.reason === "format_drift" ? error.details.candidates[0] : undefined;
		assert.isDefined(first);
		await retry({ old: first.old, new: "replacement" });
	});

	it.each([
		{
			name: "格式归一化存在多个候选时不把其中一个报告为唯一候选", path: "a.txt",
			source: "first: return value;\nsecond: return   value;\n", old: "return  value;", next: "return next;",
		},
		{
			name: "丢弃错误上下文后，同一行出现两次的文本不能作为唯一候选重试", path: "boundary.txt",
			source: "target target\n", old: "missing\ntarget", next: "replacement",
		},
	])("$name", async ({ path, source, old, next }) => {
		const { apply, contents } = await prepare(path, source);
		const { error } = expectFailure(await apply({ old, new: next }), "OLD_TEXT_NOT_FOUND");
		expect(error.details?.reason).not.toBe("format_drift");
		expect(await contents()).toBe(source);
	});

	it("返回所有锚点对应的邻近候选", async () => {
		const source = [
			"function first() {\n  return commonValue;\n}\n",
			"function targetHandler() {\n  return actualValue;\n}\n",
			"function last() {\n  return commonValue;\n}\n",
		].join("");
		const { apply, contents } = await prepare("a.txt", source);
		const old = "function targetHandler() {\n  return expectedValue;\n}";
		const failure = expectFailure(await apply({ old, new: "updated" }), "OLD_TEXT_NOT_FOUND");
		expect(failure.error).toMatchObject({
			...guidance,
			details: {
				reason: "anchor_candidates",
				candidates: expect.arrayContaining([{ line: 2, text: expect.stringContaining("targetHandler") }]),
			},
		});
		expect(formatErrorModelResult(failure)).toContain('near line 2 text="');
		expect(await contents()).toBe(source);
	});

	it("重复 old 返回总数、最短唯一 old/new 和起始行号", async () => {
		const rest = 'const mode = "prod";\nconst mode = "test";\n';
		const { apply, retry, contents } = await prepare("a.txt", 'const mode = "dev";\n' + rest);
		const { error } = expectFailure(await apply({ old: "const mode =", new: "let mode =" }), "OLD_TEXT_NOT_UNIQUE");
		const hints = ["d", "p", "t"].map((letter, index) => ({
			line: index + 1, old: expect.stringContaining(letter), new: expect.stringContaining("let mode"),
		}));
		expect(error).toMatchObject({ ...guidance, details: { matches: 3, hints } });
		const [first] = error.details.hints;
		assert.isDefined(first);
		await retry(first);
		expect(await contents()).toBe('let mode = "dev";\n' + rest);
	});

	const left = "x".repeat(4_000);
	const right = "y".repeat(4_000);
	it.each([
		{
			name: "长公共上下文中返回最短唯一提示", path: "a.txt",
			source: `a${left}TARGET${right}|b${left}TARGET${right}`, old: "TARGET", next: "NEW",
			hints: [
				{ line: 1, old: `TARGET${right}|`, new: `NEW${right}|` },
				{ line: 1, old: `b${left}TARGET`, new: `b${left}NEW` },
			],
		},
		{
			name: "提示按 Unicode code point 扩展上下文", path: "unicode.txt",
			source: "😀目标x\n😁目标x\n", old: "目标", next: "替换",
			hints: [{ line: 1, old: "😀目标", new: "😀替换" }, { line: 2, old: "😁目标", new: "😁替换" }],
		},
	])("$name", async ({ path, source, old, next, hints }) => {
		const { apply } = await prepare(path, source);
		const { error } = expectFailure(await apply({ old, new: next }), "OLD_TEXT_NOT_UNIQUE");
		expect(error.details.hints).toMatchObject(hints);
	});

	it("重叠候选上下文仍能重试对应的 occurrence", async () => {
		const { apply, retry, contents } = await prepare("overlap.txt", "aaaa");
		const { error } = expectFailure(await apply({ old: "aa", new: "X" }), "OLD_TEXT_NOT_UNIQUE");
		expect(error.details.hints).toMatchObject([
			{ line: 1, old: "aaa", new: "Xa" }, { line: 1, old: "aaaa", new: "aaX" },
		]);
		const [, second] = error.details.hints;
		assert.isDefined(second);
		await retry(second);
		expect(await contents()).toBe("aaX");
	});

	it("列出重复清单的全部位置，重试只修改一处并保留 Unicode 和 CRLF", async () => {
		const source = "- [ ] 😀检查配置\r\n".repeat(9);
		const { apply, retry, contents } = await prepare("checklist.md", source);
		const { error } = expectFailure(await apply({ old: "检查配置", new: "检查完成" }), "OLD_TEXT_NOT_UNIQUE");
		expect(error.details.hints).toHaveLength(9);
		const [first] = error.details.hints;
		assert.isDefined(first);
		expect(first.line).toBe(1);
		await retry(first);
		expect(await contents()).toBe(source.replace("检查配置", "检查完成"));
	});

	it("replace_all 的后续匹配与另一项重叠时整批不写入", async () => {
		const original = "same same xyz\n";
		const { apply, contents } = await prepare("a.txt", original);
		expectFailure(await apply({ old: "same", new: "SAME", replace_all: true }, { old: "same xyz", new: "tail" }), {
			code: "OVERLAPPING_REPLACEMENTS", edit_index: 1,
		});
		expect(await contents()).toBe(original);
	});

	it("版本冲突不会覆盖外部修改", async () => {
		const { apply, contents } = await prepare("a.txt", "old\n");
		await seed("a.txt", "external\n");
		expectFailure(await apply(replacement), { code: "STALE_READ", path: "a.txt", next: expect.any(String) });
		expect(await contents()).toBe("external\n");
	});

	it("混合换行不区分 LF 与 CRLF，批量替换保留各处换行", async () => {
		const { apply, contents } = await prepare("mixed.txt", "a\r\nb\n中\r\na\nb");
		const edit = { old: "a\nb", new: "A\nB" };
		expectFailure(await apply(edit), "OLD_TEXT_NOT_UNIQUE");
		await apply({ ...edit, replace_all: true });
		expect(await contents()).toBe("A\r\nB\n中\r\nA\nB");
	});

	it("保留 UTF-8 BOM、CRLF 和无尾部换行", async () => {
		const cases = [
			{ path: "bom.txt", source: "\ufeffold\n", change: replacement, expected: "\ufeffnew\n" },
			{ path: "unicode.txt", source: "\ufeffold", change: { old: "old", new: "中𠮷" }, expected: "\ufeff中𠮷" },
			{ path: "crlf.txt", source: "a\r\nb\r\n", change: { old: "a\n", new: "A\n" }, expected: "A\r\nb\r\n" },
			{ path: "nonewline.txt", source: "a\nb", change: { old: "a\r\nb", new: "a\r\nB" }, expected: "a\nB" },
		];
		for (const { path, source } of cases) await seed(path, source);
		for (const { path } of cases) expect(await read({ path })).toHaveProperty("version");
		for (const { path, change } of cases) await edit({ path, edits: [change] });
		for (const { path, expected } of cases) expect(await readFile(file(path))).toEqual(Buffer.from(expected));
	});
});
