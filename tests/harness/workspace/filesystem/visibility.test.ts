import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { preserveEnv, setTestHome } from "../../../helpers/lifecycle.ts";
import { createCrudTestContext } from "../../tools/files/crud-fixtures.ts";
import { workspaceTools } from "./fixtures.ts";

const files = createCrudTestContext();
preserveEnv("HOME", "USERPROFILE");

async function write(relative: string, content = "text") {
	const absolute = path.join(files.workspace, relative);
	await mkdir(path.dirname(absolute), { recursive: true });
	await writeFile(absolute, content);
}

async function ignoreSource(path: string) {
	const result = await files.read({ path });
	if ("error" in result) throw new Error(result.error.message);
	return result.ignore_source;
}

describe("显式访问时的忽略规则", () => {
	it("配置中的用户目录、相对文件名和外部绝对路径对读操作生效", async () => {
		setTestHome(files.workspace);
		const external = path.join(files.outside, "external.txt");
		await files.useConfig({ ignored_path: ["~/hidden.txt", "secret.txt", "cache/", external], blocked_path: ["~/blocked.txt"] });
		for (const name of ["hidden.txt", "nested/secret.txt", "nested/cache/item.txt", "blocked.txt"]) await write(name);
		await writeFile(external, "outside");
		const run = workspaceTools(files.workspace);
		for (const name of ["hidden.txt", "nested/secret.txt", "nested/cache/item.txt", external]) {
			expect(await run("read", { path: name })).toMatchObject({ ignored: true, ignore_source: "file-tools.jsonc" });
		}
		expect(await run("read", { path: "blocked.txt" })).toMatchObject({ error: { code: "PROTECTED_PATH" } });
	});

	it(".piignore 优先于 .gitignore，子目录可以覆盖上层规则", async () => {
		await write(".gitignore", "*.txt\n");
		await write(".piignore", "!keep.txt\n");
		await write("pkg/.piignore", "keep.txt\n");
		for (const name of ["keep.txt", "drop.txt", "pkg/keep.txt"]) await write(name);
		expect(await ignoreSource("keep.txt")).toBeUndefined();
		expect(await ignoreSource("drop.txt")).toBe(".gitignore");
		expect(await ignoreSource("pkg/keep.txt")).toBe(".piignore");
	});

	it("同一来源的嵌套否定规则，不能覆盖上层最后命中的目录排除规则", async () => {
		await write(".gitignore", "dir/\n*.tmp\nclosed/\n");
		for (const dir of ["dir", "closed"]) {
			await write(`${dir}/.gitignore`, "!keep.tmp\n");
			await write(`${dir}/keep.tmp`);
		}
		expect(await ignoreSource("dir/keep.tmp")).toBeUndefined();
		expect(await ignoreSource("closed/keep.tmp")).toBe(".gitignore");
	});

	it.skipIf(process.platform === "win32")("POSIX 文件名中的反斜杠不匹配目录分隔符", async () => {
		await write(".piignore", "a/b\n");
		await write("a/b");
		await write("a\\b");
		expect(await ignoreSource("a/b")).toBe(".piignore");
		expect(await ignoreSource("a\\b")).toBeUndefined();
	});

	it.skipIf(process.platform === "win32")("忽略规则文件是符号链接时，不加载链接目标中的规则", async () => {
		const external = path.join(files.outside, "ignore");
		await writeFile(external, "keep.txt\n");
		await symlink(external, path.join(files.workspace, ".piignore"));
		await write("keep.txt");
		expect(await ignoreSource("keep.txt")).toBeUndefined();
	});

	it(".piignore 不是有效 UTF-8 时仍应用 .gitignore", async () => {
		await write(".gitignore", "*.tmp\n");
		await writeFile(path.join(files.workspace, ".piignore"), Buffer.from([0xc3, 0x28]));
		await write("output.tmp");
		expect(await ignoreSource("output.tmp")).toBe(".gitignore");
	});
});
