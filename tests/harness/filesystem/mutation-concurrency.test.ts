import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { contentHash } from "../../../src/harness/filesystem/services/text.ts";
import { deferredVoid as deferred } from "../../helpers/async.ts";
import { textBytes as bytes } from "./fixtures.ts";
import { commitBytes, mutationOptions, useMutationFixture } from "./mutation-fixtures.ts";

const test = useMutationFixture("o-pi-mutation-concurrency-");
const { openMutation, openRuntime, resolveTarget } = test;
let workspace: string;
beforeEach(() => { workspace = test.workspace; });

describe("filesystem mutation concurrency", () => {
	it("运行时关闭会取消活动租约中的写入与等待", async () => {
		const lease = await openRuntime();
		const other = await openRuntime();
		const target = await resolveTarget(lease, "same");
		const entered = deferred();
		const release = deferred();
		const active = lease.filesystem.mutations.run(target, mutationOptions, async () => {
			entered.resolve();
			await release.promise;
			return { bytes: bytes("active"), prepared: undefined };
		});
		await entered.promise;
		const waiting = commitBytes(other, await resolveTarget(other, "same"), bytes("waiting"));
		test.runtime.dispose();
		try {
			await expect(waiting).rejects.toMatchObject({ error: { code: "aborted" } });
		} finally { release.resolve(); }
		await expect(active).rejects.toMatchObject({ error: { code: "aborted" } });
	});
	it("serializes the same target, runs different targets concurrently, and releases after exceptions", async () => {
		const opened = await openRuntime();
		const same = await resolveTarget(opened, "same.txt");
		const other = await resolveTarget(opened, "other.txt");
		const firstEntered = deferred();
		const firstRelease = deferred();
		let secondEntered = false;
		const first = opened.filesystem.mutations.run(same, mutationOptions, async () => {
			firstEntered.resolve();
			await firstRelease.promise;
			return { prepared: undefined, bytes: bytes("one") };
		});
		await firstEntered.promise;
		const second = opened.filesystem.mutations.run(same, mutationOptions, () => {
			secondEntered = true;
			return { prepared: undefined, bytes: bytes("two") };
		});
		const otherEntered = deferred();
		const otherRelease = deferred();
		const parallel = opened.filesystem.mutations.run(other, mutationOptions, async () => {
			otherEntered.resolve();
			await otherRelease.promise;
			return { prepared: undefined, bytes: bytes("parallel") };
		});
		await otherEntered.promise;
		expect(secondEntered).toBe(false);
		otherRelease.resolve();
		firstRelease.resolve();
		expect((await first).receipt.hash).toBe(contentHash(bytes("one")));
		expect((await second).receipt.hash).toBe(contentHash(bytes("two")));
		expect((await parallel).receipt.hash).toBe(contentHash(bytes("parallel")));

		const failureEntered = deferred();
		const failureRelease = deferred();
		const failure = opened.filesystem.mutations.run(same, mutationOptions, async () => {
			failureEntered.resolve();
			await failureRelease.promise;
			throw new Error("transform failed");
		});
		await failureEntered.promise;
		const afterFailure = commitBytes(opened, same, bytes("recovered"));
		failureRelease.resolve();
		await expect(failure).rejects.toThrow();
		expect(await afterFailure).toMatchObject({
			receipt: { hash: contentHash(bytes("recovered")) },
		});
	});
	it("cancels queued work with its lease without blocking later mutations", async () => {
		const activeLease = await openRuntime();
		const leaving = await openRuntime();
		const target = await resolveTarget(activeLease, "queued.txt");
		const otherTarget = await resolveTarget(leaving, "queued.txt");
		const activeEntered = deferred();
		const activeRelease = deferred();
		const active = activeLease.filesystem.mutations.run(target, mutationOptions, async () => {
			activeEntered.resolve();
			await activeRelease.promise;
			return { prepared: undefined, bytes: bytes("active") };
		});
		await activeEntered.promise;

		const cancelled = commitBytes(leaving, otherTarget, bytes("cancelled"));
		const next = await openRuntime();
		const later = commitBytes(next, await resolveTarget(next, "queued.txt"), bytes("later"));
		leaving.dispose();
		try {
			await expect(cancelled).rejects.toMatchObject({ error: { code: "aborted" } });
		} finally { activeRelease.resolve(); }
		await Promise.all([active, later]);
		expect(await readFile(path.join(workspace, "queued.txt"), "utf8")).toBe("later");
	});
	it.skipIf(process.platform === "win32")("rechecks a queued target after it becomes a blocked symlink", async () => {
		const protectedDirectory = path.join(test.root, "protected");
		const protectedFile = path.join(protectedDirectory, "secret.txt");
		await mkdir(protectedDirectory);
		await writeFile(protectedFile, "secret");
		const mutation = await openMutation("queued.txt", { initial: "safe", blockedPaths: [`${protectedDirectory}/`] });
		const entered = deferred();
		const release = deferred();
		const active = mutation.run(async () => {
			entered.resolve();
			await release.promise;
			return { prepared: undefined, bytes: bytes("unsafe") };
		});
		await entered.promise;
		const queued = mutation.commit(bytes("unsafe"));
		await rm(path.join(workspace, "queued.txt"));
		await symlink(protectedFile, path.join(workspace, "queued.txt"));
		release.resolve();
		await expect(active).rejects.toMatchObject({ error: { code: "blocked" } });
		await expect(queued).rejects.toMatchObject({ error: { code: "blocked" } });
		expect(await readFile(protectedFile, "utf8")).toBe("secret");
	});
	it.skipIf(process.platform === "win32")("serializes stale refs that freshly converge on one canonical target", async () => {
		const one = path.join(workspace, "one-key.txt");
		const two = path.join(workspace, "two-key.txt");
		const shared = path.join(workspace, "shared-key.txt");
		const firstLink = path.join(workspace, "first-key.txt");
		const secondLink = path.join(workspace, "second-key.txt");
		await writeFile(one, "one");
		await writeFile(two, "two");
		await writeFile(shared, "shared");
		await symlink(one, firstLink);
		await symlink(two, secondLink);
		const opened = await openRuntime();
		const first = await resolveTarget(opened, "first-key.txt");
		const second = await resolveTarget(opened, "second-key.txt");
		await rm(firstLink);
		await rm(secondLink);
		await symlink(shared, firstLink);
		await symlink(shared, secondLink);
		let active = 0;
		let maxActive = 0;
		const transform = async () => {
			active += 1;
			maxActive = Math.max(maxActive, active);
			await new Promise<void>((resolve) => setImmediate(resolve));
			active -= 1;
			return { prepared: undefined, bytes: bytes("updated") };
		};
		const results = await Promise.all([
			opened.filesystem.mutations.run(first, mutationOptions, transform),
			opened.filesystem.mutations.run(second, mutationOptions, transform),
		]);
		for (const result of results) expect(result.receipt.hash).toBe(contentHash(bytes("updated")));
		expect(maxActive).toBe(1);
		expect(await readFile(shared, "utf8")).toBe("updated");
	});


});
