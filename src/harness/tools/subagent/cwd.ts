import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { relativePathWithin } from "../../workspace/filesystem/kernel/access-policy.ts";

export async function resolveAgentCwd(canonicalRoot: string, input: string): Promise<string> {
	const target = await realpath(path.resolve(canonicalRoot, input));
	if (relativePathWithin(canonicalRoot, target, path) === undefined) throw new Error(`cwd escapes workspace: ${input}`);
	if (!(await stat(target)).isDirectory()) throw new Error(`Not a workspace directory: ${input}`);
	return target;
}
