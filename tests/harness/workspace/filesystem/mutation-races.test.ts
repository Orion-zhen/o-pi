import { chmod, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { useMutationFixture } from "./mutation-fixtures.ts";

const test = useMutationFixture("o-pi-mutation-races-");

describe("校验写入目标后再提交", () => {
	it("准备写入时文件被外部改写，不覆盖新内容，也不留下临时文件", async () => {
		const mutation = await test.openMutation("stale.txt", "before");
		const file = path.join(test.workspace, "stale.txt");
		await expect(mutation.run(async () => {
			await writeFile(file, "external");
			return "replacement";
		})).rejects.toMatchObject({ error: { code: "changed-during-read" } });
		expect(await readFile(file, "utf8")).toBe("external");
		expect(await readdir(test.workspace)).toEqual(["stale.txt"]);
	});

	it.skipIf(process.platform === "win32")("链接在提交前改指向内容相同的另一文件，不写入任一目标", async () => {
		const first = path.join(test.workspace, "one.txt"), second = path.join(test.workspace, "two.txt");
		const link = path.join(test.workspace, "link.txt");
		await writeFile(first, "same");
		await writeFile(second, "same");
		await symlink(first, link);
		const mutation = await test.openMutation("link.txt");
		await expect(mutation.run(async () => {
			await rm(link);
			await symlink(second, link);
			return "replacement";
		})).rejects.toMatchObject({ error: { code: "changed-during-read" } });
		expect(await readFile(first, "utf8")).toBe("same");
		expect(await readFile(second, "utf8")).toBe("same");
	});

	it.skipIf(process.platform === "win32")("替换已有文件时保留文件权限", async () => {
		const mutation = await test.openMutation("mode.txt", "before");
		const file = path.join(test.workspace, "mode.txt");
		await chmod(file, 0o640);
		await mutation.run(() => "after");
		expect((await stat(file)).mode & 0o7777).toBe(0o640);
	});
});
