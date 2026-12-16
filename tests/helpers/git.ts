import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 创建不受全局 fsmonitor 与签名配置影响的最小 Git 仓库。 */
export async function initializeGitRepository(root: string): Promise<string> {
	const trackedFile = path.join(root, "tracked.txt");
	await execGit(root, ["init", "--quiet"]);
	await execGit(root, ["config", "core.fsmonitor", "false"]);
	await writeFile(trackedFile, "tracked\n");
	await execGit(root, ["add", "--", path.basename(trackedFile)]);
	await execGit(root, [
		"-c", "user.name=Test",
		"-c", "user.email=test@example.com",
		"-c", "commit.gpgsign=false",
		"commit", "--quiet", "-m", "initial",
	]);
	// 先稳定提交后的 index，再由测试单独使 stat 信息失效。
	await execGit(root, ["status", "--porcelain"]);
	return trackedFile;
}

export async function execGit(root: string, args: readonly string[]): Promise<string> {
	const { stdout } = await execFileAsync("git", ["-C", root, ...args], { encoding: "utf8" });
	return stdout;
}

export async function createWorkspaceRepository(cwd: string) {
	const git = (...args: string[]) => execGit(cwd, args);
	await mkdir(path.join(cwd, "src"));
	await mkdir(path.join(cwd, "docs"));
	await git("init", "-b", "main");
	await git("config", "user.name", "Test");
	await git("config", "user.email", "test@example.invalid");
	await git("config", "core.autocrlf", "false");
	await writeFile(path.join(cwd, ".gitignore"), "node_modules/\ndist/\n*.log\n");
	await writeFile(path.join(cwd, "src/修改.ts"), "original\n");
	await writeFile(path.join(cwd, "docs/deleted.md"), "delete this\n");
	await writeFile(path.join(cwd, "old name.txt"), "rename this\n");
	await git("add", ".");
	await git("commit", "--no-gpg-sign", "-m", "initial");
}
