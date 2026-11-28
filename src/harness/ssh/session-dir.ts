import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export async function prepareSshSessionDir(agentDir: string, host: string, root: string): Promise<string> {
	const parent = path.resolve(agentDir, "ssh-workspaces", host);
	// 按 Pi SDK 规则编码远端真实路径，不让宿主路径解析器添加 Windows 盘符。
	const dir = path.join(parent, `--${root.slice(1).replace(/[/\\:]/gu, "-")}--`);
	const marker = path.join(".pi", "ssh-target.json");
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
	// 空技能目录让 SDK 对远端项目执行正常的信任检查。
	await mkdir(path.join(dir, ".pi", "skills"), { recursive: true, mode: 0o700 });
	return dir;
}
