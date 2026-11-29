import { execFile } from "node:child_process";

export function worktreeGit(cwd: string, args: string[], signal: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		execFile("git", ["--no-optional-locks", "--literal-pathspecs", ...args], {
			cwd, signal, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 15_000,
			env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
		}, (error, stdout, stderr) => {
			if (!error) resolve({ code: 0, stdout, stderr });
			else if (typeof error.code === "number" && !error.killed) resolve({ code: error.code, stdout, stderr });
			else reject(error);
		});
	});
}
