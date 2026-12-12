import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { ancestorDirectories, safeRealpath } from "./paths.ts";

export const resourceExists = (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined;

export function isSkillsPlaceholder(skills: string): boolean {
	return lstatSync(skills).isDirectory() && readdirSync(skills).length === 0;
}

/** Pi 要求信任的资源。宿主 SSH 会话目录中的空 skills 只是 CLI 占位，不是技能。 */
export function hasRemoteSessionResources(cwd: string, side: "host" | "worker"): boolean {
	const root = realpathSync(cwd);
	const pi = path.join(root, ".pi");
	if (["settings.json", "mcp.json", "extensions", "prompts", "themes", "SYSTEM.md", "APPEND_SYSTEM.md"].some(name => resourceExists(path.join(pi, name)))) return true;
	const skills = path.join(pi, "skills");
	if (resourceExists(skills) && (side === "worker" || !isSkillsPlaceholder(skills))) return true;
	const home = homedir();
	const userHome = safeRealpath(home) ?? home;
	for (const dir of ancestorDirectories(root)) {
		if (path.relative(dir, userHome) !== "" && resourceExists(path.join(dir, ".agents/skills"))) return true;
	}
	return false;
}
