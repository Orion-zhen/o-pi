import { readFile, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { captureGitRevision } from "../../../src/harness/telemetry/revision.ts";
import { initializeGitRepository } from "../../helpers/git.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-telemetry-revision-");

describe("telemetry git revision", () => {
	it("SSH 只记录远端 Git 数据，查询失败不尝试宿主同名仓库", async () => {
		await initializeGitRepository(temp.path);
		const calls: string[][] = [];
		const revision = await captureGitRevision(temp.path, async args => {
			calls.push(args);
			return Buffer.from(args.includes("rev-parse") ? "/srv/remote\nremote-commit\n" : "");
		});
		expect(revision).toEqual({ root: "/srv/remote", commit: "remote-commit", dirty: false });
		expect(calls.every(args => args[2] === temp.path)).toBe(true);
		expect(await captureGitRevision(temp.path, async () => { throw new Error("Disconnected"); })).toBeUndefined();
	});
	it("采集版本信息不刷新 index 或创建 optional lock", async () => {
		const trackedFile = await initializeGitRepository(temp.path);
		const indexPath = path.join(temp.path, ".git", "index");
		const lockPath = `${indexPath}.lock`;
		const before = await readFile(indexPath);
		const future = new Date(Date.now() + 60_000);
		await utimes(trackedFile, future, future);

		await expect(captureGitRevision(temp.path)).resolves.toMatchObject({
			root: temp.path,
			dirty: false,
			commit: expect.stringMatching(/^[0-9a-f]{40,64}$/u),
		});

		expect(await readFile(indexPath)).toEqual(before);
		await expect(stat(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
	});
});
