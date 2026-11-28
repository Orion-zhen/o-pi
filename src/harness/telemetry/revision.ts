import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";

import type { GitRevision } from "./types.ts";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 2_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/** Git 状态仅用于遥测；查询失败时省略版本信息。 */
export async function captureGitRevision(cwd: string, remoteGit?: typeof localGit): Promise<GitRevision | undefined> {
	const signal = AbortSignal.timeout(GIT_TIMEOUT_MS);
	const run = remoteGit ?? localGit;
	const git = async (args: string[]) => (await run(["--no-optional-locks", "-C", cwd, ...args], signal)).toString("utf8");
	try {
		const [identity, status] = await Promise.all([
			git(["rev-parse", "--show-toplevel", "HEAD"]),
			git(["status", "--porcelain=v1", "-z"]),
		]);
		const separator = identity.lastIndexOf("\n", identity.length - 2);
		if (separator < 0) return undefined;
		const root = (remoteGit ? path.posix : path).normalize(identity.slice(0, separator));
		const commit = identity.slice(separator + 1).trim();
		const dirty = status.length > 0;
		if (!dirty) return { root, commit, dirty: false };
		const diff = await git(["diff", "--binary", "HEAD", "--"]);
		return {
			root,
			commit,
			dirty: true,
			dirty_diff_hash: createHash("sha256").update(status).update("\0").update(diff).digest("hex"),
		};
	} catch {
		return undefined;
	}
}

async function localGit(args: string[], signal: AbortSignal): Promise<Buffer> {
	const result = await execFileAsync("git", args, {
		encoding: "buffer", signal,
		maxBuffer: GIT_MAX_BUFFER,
		windowsHide: true,
	});
	return result.stdout;
}
