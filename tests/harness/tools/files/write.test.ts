import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { contentHash } from "../../../../src/harness/workspace/filesystem/services/text.ts";
import { createCrudTestContext } from "./crud-fixtures.ts";
import { expectFailure } from "./result-fixtures.ts";

const { file, external, seed, text, useConfig, write, edit } = createCrudTestContext();

describe("write", () => {
	it("拒绝超过 write 单文件上限的输入和已有 snapshot，且不修改目标", async () => {
		await useConfig({ limits: { write_max_file_bytes: 1024 } });
		const original = "x".repeat(1025);
		await seed("existing-large.txt", original);
		const exceeded = { code: "OUTPUT_LIMIT_EXCEEDED", details: { limit: 1024, size: 1025 } } as const;
		expectFailure(await write({ path: "new-large.txt", content: "y".repeat(1025) }), exceeded);
		await expect(readFile(file("new-large.txt"))).rejects.toMatchObject({ code: "ENOENT" });
		expectFailure(await write({ path: "existing-large.txt", content: "small" }), exceeded);
		expect(await text("existing-large.txt")).toBe(original);

		const content = "z".repeat(1024);
		expect(await write({ path: "exact-limit.txt", content })).toMatchObject({ status: "written", after_size_bytes: 1024 });
		expect(await text("exact-limit.txt")).toBe(content);
	});

	it.each([
		{ name: "创建缺失父目录并写入 UTF-8 内容", path: "new/dir/file.txt", content: "hello\n你好\n", added: "+1 hello" },
		{ name: "覆盖已有文件，不要求先 read", path: "a.txt", content: "new\n", added: "+1 new", original: "old\n" },
	])("$name", async ({ path, content, added, original }) => {
		const before = original === undefined ? undefined : Buffer.from(original);
		if (before) await seed(path, before);
		const bytes = Buffer.from(content);
		const result = await write({ path, content });
		expect(result).toMatchObject({
			status: "written", path, action: before ? "modify" : "create", bytes: bytes.byteLength,
			after_version: contentHash(bytes), after_size_bytes: bytes.byteLength, diff: expect.stringContaining(added),
		});
		if (before) {
			expect(result).toMatchObject({
				before_version: contentHash(before), before_size_bytes: before.byteLength, diff: expect.stringContaining("-1 old"),
			});
		} else {
			expect(result).not.toHaveProperty("before_version");
			expect(result).not.toHaveProperty("before_size_bytes");
		}
		expect(await text(path)).toBe(content);
	});

	it("写入后允许直接 edit，并继续检测外部修改", async () => {
		const original = { path: "a.txt", content: "old\n" };
		const change = { path: "a.txt", edits: [{ old: "old", new: "new" }] };
		await write(original);
		expect(await edit(change)).toMatchObject({ status: "applied", path: "a.txt" });
		await write(original);
		await seed("a.txt", "external\n");
		expectFailure(await edit(change), { code: "STALE_READ", path: "a.txt" });
	});

	async function checkAbsoluteWrite(absolute: string, content: string, expected: string) {
		expect(await write({ path: absolute, content })).toMatchObject({ status: "written", path: expected });
		expect(await readFile(absolute, "utf8")).toBe(content);
	}

	it("允许写入 cwd 外的绝对路径", async () => {
		const target = external("nested/external.txt");
		await checkAbsoluteWrite(target, "external\n", path.normalize(target));
	});

	it("workspace 内绝对写入路径返回 workspace-relative path", async () => {
		await checkAbsoluteWrite(file("nested/inside.txt"), "inside\n", "nested/inside.txt");
	});

	it("拒绝写入 blocked path", async () => {
		await mkdir(file(".git"));
		expectFailure(await write({ path: ".git/config", content: "[core]\n" }), { code: "PROTECTED_PATH", path: ".git/config" });
	});
});
