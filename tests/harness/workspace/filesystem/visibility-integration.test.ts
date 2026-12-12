import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { useTempDir } from "../../../helpers/lifecycle.ts";
import { workspaceTools } from "./fixtures.ts";

const temp = useTempDir("o-pi-visibility-integration-");

describe("文件工具的可见性", () => {
	it("软忽略目录在 ls 中标记，显式 read 和 edit 仍可访问", async () => {
		const run = workspaceTools(temp.path);
		const file = path.join(temp.path, "dist", "schema.json");
		await mkdir(path.dirname(file));
		await writeFile(path.join(temp.path, ".piignore"), "dist/\n");
		await writeFile(file, "{\"a\":1}\n");
		expect(await run("ls", { path: "." })).toMatchObject({ entries: expect.arrayContaining([
			expect.objectContaining({ name: "dist", ignored: true, ignore_source: ".piignore" }),
		]) });
		expect(await run("read", { path: "dist/schema.json" })).toMatchObject({
			segments: [{ content: "{\"a\":1}\n" }], ignored: true, ignore_source: ".piignore",
		});
		expect(await run("edit", { path: "dist/schema.json", edits: [{ old: "1", new: "2" }] })).toMatchObject({ status: "applied" });
		expect(await readFile(file, "utf8")).toBe("{\"a\":2}\n");
	});

	it("find 遍历被忽略的目录时，只返回被更高优先级规则重新纳入的文件", async () => {
		const run = workspaceTools(temp.path);
		await mkdir(path.join(temp.path, "pkg", "generated"), { recursive: true });
		await writeFile(path.join(temp.path, ".gitignore"), "generated/\n");
		await writeFile(path.join(temp.path, "pkg", ".piignore"), "!generated/keep.txt\n");
		for (const name of ["keep.txt", "drop.txt"]) await writeFile(path.join(temp.path, "pkg", "generated", name), name);
		expect(await run("find", { query: ".txt$" })).toMatchObject({ matches: [{ path: "pkg/generated/keep.txt" }] });
	});

	it("edit 修改 .piignore 后，下一次 ls 使用新规则", async () => {
		const run = workspaceTools(temp.path);
		await writeFile(path.join(temp.path, ".piignore"), "old.txt\n");
		for (const name of ["old.txt", "new.txt"]) await writeFile(path.join(temp.path, name), name);
		await run("read", { path: ".piignore" });
		expect(await run("edit", { path: ".piignore", edits: [{ old: "old.txt", new: "new.txt" }] })).toMatchObject({ status: "applied" });
		const listed = await run("ls", { path: "." });
		if ("error" in listed) throw new Error(listed.error.message);
		expect(listed.entries.filter(entry => entry.ignored).map(entry => entry.name)).toEqual(["new.txt"]);
		expect(listed.entries.map(entry => entry.name)).toContain("old.txt");
	});
});
