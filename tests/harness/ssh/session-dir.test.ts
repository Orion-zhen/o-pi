import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { prepareSshSessionDir } from "../../../src/harness/ssh/session-dir.ts";

it("按主机和 SDK 目录名保存 SSH 会话，保留远端路径中的空格和中文", async () => {
	const profile = await mkdtemp(path.join(tmpdir(), "opi-ssh-profile-"));
	try {
		const hostDir = path.join(profile, "ssh-workspaces", "devbox");
		for (const [root, name] of [["/", "----"], ["/srv/app", "--srv-app--"], ["/仓库/项目 A:b\\c", "--仓库-项目 A-b-c--"]] as const) {
			const open = () => prepareSshSessionDir(profile, "devbox", root);
			expect(await Promise.all([open(), open()])).toEqual([path.join(hostDir, name), path.join(hostDir, name)]);
		}
	} finally { await rm(profile, { recursive: true, force: true }); }
});

it("并发打开同名工作区时只有一个目标可以使用该目录", async () => {
	const profile = await mkdtemp(path.join(tmpdir(), "opi-ssh-profile-"));
	try {
		const roots = ["/srv/app-core", "/srv/app/core"];
		const open = (root: string) => prepareSshSessionDir(profile, "devbox", root);
		const results = await Promise.allSettled(roots.map(open));
		expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
		for (const [index, root] of roots.entries()) {
			if (results[index]?.status === "fulfilled") await expect(open(root)).resolves.toBe(path.join(profile, "ssh-workspaces/devbox/--srv-app-core--"));
			else await expect(open(root)).rejects.toThrow(/different SSH alias/u);
		}
		expect(await readdir(path.join(profile, "ssh-workspaces/devbox"))).toEqual(["--srv-app-core--"]);
	} finally { await rm(profile, { recursive: true, force: true }); }
});
