import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isSshSessionCwd } from "./session-cwd.ts";
import { isSshHost } from "./target.ts";
import { isFullyQualifiedPath } from "../filesystem/kernel/access-policy.ts";

const marker = path.join(".pi", "ssh-target.json");

export const sshSessionRoot = (agentDir: string) => path.resolve(agentDir, "ssh-workspaces");

function sshSessionDirectory(agentDir: string, host: string, root: string): string {
	return path.join(sshSessionRoot(agentDir), host, `--${root.replace(/^\//u, "").replace(/[/\\:]/gu, "-")}--`);
}

export function readSshSessionTarget(agentDir: string, dir: string): { host: string; root: string } {
	const record: unknown = JSON.parse(readFileSync(path.join(dir, marker), "utf8"));
	if (Array.isArray(record) && record.length === 2) {
		const [host, root] = record;
		if (isSshHost(host) && typeof root === "string" && !/[\0\r\n]/u.test(root)
			&& (isFullyQualifiedPath(root, path.posix) || isFullyQualifiedPath(root, path.win32))
			&& isSshSessionCwd(sshSessionDirectory(agentDir, host, root), dir)) return { host, root };
	}
	throw new Error(`无效 SSH 会话目录：${dir}`);
}

export async function prepareSshSessionDir(agentDir: string, host: string, root: string): Promise<string> {
	const dir = sshSessionDirectory(agentDir, host, root);
	const parent = path.dirname(dir);
	const target = JSON.stringify([host, root]);
	if (!existsSync(dir)) {
		await mkdir(parent, { recursive: true, mode: 0o700 });
		const staged = await mkdtemp(path.join(parent, ".init-"));
		try {
			await mkdir(path.join(staged, ".pi"), { mode: 0o700 });
			await writeFile(path.join(staged, marker), target, { mode: 0o600 });
			// 原子发布目录和归属记录，避免并发启动时两个目标占用同一个 SDK 目录名。
			try { await rename(staged, dir); }
			catch (error) { if (!existsSync(path.join(dir, marker))) throw error; }
		} finally { await rm(staged, { recursive: true, force: true }); }
	}
	if (await readFile(path.join(dir, marker), "utf8") !== target) {
		throw new Error(`SSH workspace directory name collision: ${dir}. Use a different SSH alias for ${host}:${root}.`);
	}
	return dir;
}
