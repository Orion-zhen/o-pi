import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { workspaceTools } from "./fixtures.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-namespace-platform-");

describe("工作区路径", () => {
	it("两个点开头的普通文件名仍显示为工作区相对路径", async () => {
		const file = path.join(temp.path, "..cache");
		await writeFile(file, "cache");
		expect(await workspaceTools(temp.path)("read", { path: file })).toMatchObject({ path: "..cache", segments: [{ content: "cache" }] });
	});

	it.skipIf(process.platform === "win32")("通过目录链接打开工作区时，绝对路径也按工作区相对路径显示", async () => {
		const real = path.join(temp.path, "real"), alias = path.join(temp.path, "alias");
		await mkdir(real);
		await writeFile(path.join(real, "a.txt"), "a");
		await symlink(real, alias, "dir");
		expect(await workspaceTools(alias)("read", { path: path.join(alias, "a.txt") })).toMatchObject({ path: "a.txt", segments: [{ content: "a" }] });
	});

	it.skipIf(process.platform === "win32")("目标文件或父目录是符号链接时，读写不能绕过 .git 保护", async () => {
		const run = workspaceTools(temp.path);
		const blocked = path.join(temp.path, ".git"), file = path.join(blocked, "config");
		await mkdir(blocked);
		await writeFile(file, "original");
		await symlink(file, path.join(temp.path, "config-link"));
		await symlink(blocked, path.join(temp.path, "dir-link"), "dir");
		await symlink(path.join(blocked, "missing"), path.join(temp.path, "dangling"));
		const denied = { status: "failed", error: { code: "PROTECTED_PATH" } };
		expect(await run("read", { path: "config-link" })).toMatchObject(denied);
		for (const target of ["config-link", "dir-link/new/file.txt", "dangling"]) {
			expect(await run("write", { path: target, content: "new" })).toMatchObject(denied);
		}
		expect(await readFile(file, "utf8")).toBe("original");
	});

	it.skipIf(process.platform === "win32")("写入未受保护的悬空链接时创建目标文件", async () => {
		const target = path.join(temp.path, "target.txt");
		await symlink(target, path.join(temp.path, "link.txt"));
		expect(await workspaceTools(temp.path)("write", { path: "link.txt", content: "new" })).toMatchObject({ status: "written" });
		expect(await readFile(target, "utf8")).toBe("new");
	});

	it.runIf(process.platform === "win32")("在大小写不同的目录路径下查找文件，结果使用工作区路径分隔符", async () => {
		await mkdir(path.join(temp.path, "CaseDir", "Nested"), { recursive: true });
		await writeFile(path.join(temp.path, "CaseDir", "Nested", "File.txt"), "x");
		const result = await workspaceTools(temp.path)("find", { path: ["casedir"], query: "File.txt" });
		if ("error" in result) throw new Error(result.error.message);
		expect(result.matches.map(match => match.path.toLowerCase())).toEqual(["casedir/nested/file.txt"]);
	});
});
