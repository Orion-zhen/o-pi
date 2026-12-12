import { execFile } from "node:child_process";
import { promisify } from "node:util";

export async function hasGit(): Promise<boolean> {
	try {
		await promisify(execFile)("git", ["--version"]);
		return true;
	} catch {
		return false;
	}
}
