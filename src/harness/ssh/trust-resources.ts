import { mkdir, rmdir } from "node:fs/promises";
import path from "node:path";
import { hasPiResources, isSkillsPlaceholder, resourceExists } from "../project-trust-resources.ts";

export function hasSshSessionResources(dir: string) { return hasPiResources(dir, true); }

/** SDK 只检查宿主 cwd，用空目录标记远端有受保护资源。 */
export async function syncSshTrustResources(dir: string, required: boolean): Promise<void> {
	const skills = path.join(dir, ".pi", "skills");
	if (required) {
		if (!resourceExists(skills)) await mkdir(skills, { recursive: true, mode: 0o700 });
		return;
	}
	try {
		if (isSkillsPlaceholder(skills)) await rmdir(skills);
	} catch (error) {
		if (!(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTEMPTY"))) throw error;
	}
}
