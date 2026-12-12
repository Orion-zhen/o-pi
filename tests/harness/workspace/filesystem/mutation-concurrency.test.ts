import { mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { deferredVoid } from "../../../helpers/async.ts";
import { useMutationFixture } from "./mutation-fixtures.ts";

const test = useMutationFixture("o-pi-mutation-concurrency-");

describe("并发写入同一文件", () => {
	it("关闭运行时会取消正在准备的写入和等待中的写入", async () => {
		const first = await test.openMutation("same.txt", "original"), second = await test.openMutation("same.txt");
		const started = deferredVoid(), release = deferredVoid();
		const active = first.run(async () => { started.resolve(); await release.promise; return "active"; });
		await started.promise;
		const waiting = second.run(() => "waiting");
		test.shutdown();
		try {
			await expect(waiting).rejects.toMatchObject({ error: { code: "aborted" } });
		} finally { release.resolve(); }
		await expect(active).rejects.toMatchObject({ error: { code: "aborted" } });
		expect(await readFile(path.join(test.workspace, "same.txt"), "utf8")).toBe("original");
	});

	it("关闭等待写入的租约不阻塞后续写入", async () => {
		const first = await test.openMutation("queued.txt");
		const leaving = await test.openMutation("queued.txt");
		const next = await test.openMutation("queued.txt");
		const started = deferredVoid(), release = deferredVoid();
		const active = first.run(async () => { started.resolve(); await release.promise; return "active"; });
		await started.promise;
		const cancelled = leaving.run(() => "cancelled");
		const later = next.run(() => "later");
		leaving.dispose();
		try {
			await expect(cancelled).rejects.toMatchObject({ error: { code: "aborted" } });
		} finally { release.resolve(); }
		await Promise.all([active, later]);
		expect(await readFile(path.join(test.workspace, "queued.txt"), "utf8")).toBe("later");
	});

	it.skipIf(process.platform === "win32")("提交前路径变成受保护的链接，活动和排队的写入都不能覆盖目标", async () => {
		const target = path.join(test.workspace, "queued.txt"), protectedFile = path.join(test.workspace, ".git", "config");
		const first = await test.openMutation("queued.txt", "original"), second = await test.openMutation("queued.txt");
		await mkdir(path.dirname(protectedFile));
		await writeFile(protectedFile, "protected");
		const link = path.join(test.workspace, "replacement");
		await symlink(protectedFile, link);
		const started = deferredVoid(), release = deferredVoid();
		const active = first.run(async () => { started.resolve(); await release.promise; return "active"; });
		await started.promise;
		const waiting = second.run(() => "waiting");
		const blocked = { error: { code: "blocked" } };
		const rejected = Promise.all([expect(active).rejects.toMatchObject(blocked), expect(waiting).rejects.toMatchObject(blocked)]);
		try {
			await rename(link, target);
		} finally { release.resolve(); }
		await rejected;
		expect(await readFile(protectedFile, "utf8")).toBe("protected");
	});
});
