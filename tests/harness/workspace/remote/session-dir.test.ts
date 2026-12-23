import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { prepareRemoteSessionDir, readRemoteSessionTarget } from "../../../../src/harness/workspace/remote/session-state/directory.ts";
import { hasRemoteSessionResources } from "../../../../src/harness/workspace/trust/remote.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

it("按主机和 SDK 目录名保存 SSH 会话，保留远端路径中的空格和中文", async () => {
	const profile = await mkdtemp(path.join(tmpdir(), "opi-ssh-profile-"));
	try {
		const hostDir = path.join(profile, "ssh-workspaces", "devbox");
		for (const [root, name] of [["C:\\Projects\\app", "--C--Projects-app--"], ["D:\\Projects\\app", "--D--Projects-app--"], ["/", "----"], ["/srv/app", "--srv-app--"], ["/仓库/项目 A:b\\c", "--仓库-项目 A-b-c--"]] as const) {
			const open = () => prepareRemoteSessionDir(profile, { protocol: "ssh", authority: "devbox", path: root });
			const dir = path.join(hostDir, name);
			expect(await Promise.all([open(), open()])).toEqual([dir, dir]);
			expect(readRemoteSessionTarget(profile, dir)).toEqual({ protocol: "ssh", authority: "devbox", path: root });
		}
	} finally { await rm(profile, { recursive: true, force: true }); }
});

it("直接恢复已有 SSH 归属记录，继续使用原 SDK 目录", async () => {
	const profile = await mkdtemp(path.join(tmpdir(), "opi-ssh-history-"));
	try {
		const dir = path.join(profile, "ssh-workspaces", "devbox", "--srv-app--");
		await mkdir(path.join(dir, ".pi"), { recursive: true });
		await writeFile(path.join(dir, ".pi", "ssh-target.json"), '["devbox","/srv/app"]');
		const target = readRemoteSessionTarget(profile, dir);
		expect(target).toEqual({ protocol: "ssh", authority: "devbox", path: "/srv/app" });
		expect(await prepareRemoteSessionDir(profile, target)).toBe(dir);
	} finally { await rm(profile, { recursive: true, force: true }); }
});

it("不能用其他工作区的归属记录恢复 SSH 会话", async () => {
	const profile = await mkdtemp(path.join(tmpdir(), "opi-ssh-profile-"));
	try {
		const original = await prepareRemoteSessionDir(profile, { protocol: "ssh", authority: "devbox", path: "/srv/app" });
		const other = await prepareRemoteSessionDir(profile, { protocol: "ssh", authority: "other", path: "/srv/app" });
		const marker = path.join(".pi", "ssh-target.json");
		await copyFile(path.join(original, marker), path.join(other, marker));
		expect(() => readRemoteSessionTarget(profile, other)).toThrow("无效 SSH 会话目录");
	} finally { await rm(profile, { recursive: true, force: true }); }
});

it("并发打开同名工作区时只有一个目标可以使用该目录", async () => {
	const profile = await mkdtemp(path.join(tmpdir(), "opi-ssh-profile-"));
	try {
		const roots = ["/srv/app-core", "/srv/app/core"];
		const open = (root: string) => prepareRemoteSessionDir(profile, { protocol: "ssh", authority: "devbox", path: root });
		const results = await Promise.allSettled(roots.map(open));
		expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
		for (const [index, root] of roots.entries()) {
			if (results[index]?.status === "fulfilled") await expect(open(root)).resolves.toBe(path.join(profile, "ssh-workspaces/devbox/--srv-app-core--"));
			else await expect(open(root)).rejects.toThrow(/different SSH alias/u);
		}
		expect(await readdir(path.join(profile, "ssh-workspaces/devbox"))).toEqual(["--srv-app-core--"]);
	} finally { await rm(profile, { recursive: true, force: true }); }
});

describe("SSH 项目信任", () => {
	const temp = useTempDir("opi-ssh-trust-");
	preserveEnv("HOME", "USERPROFILE");

	it("祖先的 .pi/skills 不触发 SDK 信任流程，项目内的 .agents/skills 会触发", async () => {
		setTestHome(temp.path);
		const repo = path.join(temp.path, "repo");
		const root = path.join(repo, "src");
		await mkdir(root, { recursive: true });
		await mkdir(path.join(repo, ".git"));
		await mkdir(path.join(temp.path, ".pi/skills"), { recursive: true });
		expect(hasRemoteSessionResources(root, "worker")).toBe(false);
		const skill = path.join(repo, ".pi/skills/review/SKILL.md");
		await mkdir(path.dirname(skill), { recursive: true });
		await writeFile(skill, "---\nname: review\ndescription: Review files\n---\nReview the changes.");
		expect(hasRemoteSessionResources(root, "worker")).toBe(false);
		await mkdir(path.join(repo, ".agents/skills"), { recursive: true });
		expect(hasRemoteSessionResources(root, "worker")).toBe(true);
	});
});
