import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

import { createCrudTestContext } from "../../tools/files/crud-fixtures.ts";

const git = promisify(execFile);
const hasGit = await git("git", ["--version"]).then(() => true, () => false);
const files = createCrudTestContext();

it.runIf(hasGit)("同一会话中，后续读取使用最新的忽略设置、Git 配置和索引", async () => {
	const cwd = files.workspace;
	await git("git", ["init"], { cwd });
	await writeFile(path.join(cwd, ".piignore"), "item.txt\n");
	await writeFile(path.join(cwd, ".gitignore"), "ITEM.txt\n");
	await writeFile(path.join(cwd, "ITEM.txt"), "text");
	async function source() {
		const result = await files.read({ path: "ITEM.txt" });
		if ("error" in result) throw new Error(result.error.message);
		return result.ignore_source;
	}
	await git("git", ["config", "core.ignoreCase", "true"], { cwd });
	await files.useConfig({ ignore: { piignore: false, gitignore: false } });
	expect(await source()).toBeUndefined();
	await files.useConfig({ ignore: { piignore: true, gitignore: false } });
	expect(await source()).toBe(".piignore");
	await git("git", ["config", "core.ignoreCase", "false"], { cwd });
	expect(await source()).toBeUndefined();
	await files.useConfig({ ignore: { piignore: true, gitignore: true } });
	expect(await source()).toBe(".gitignore");
	await git("git", ["add", "-f", "ITEM.txt"], { cwd });
	expect(await source()).toBeUndefined();
	await writeFile(path.join(cwd, ".piignore"), "ITEM.txt\n");
	expect(await source()).toBe(".piignore");
});
