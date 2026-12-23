import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { ancestorDirectories } from "../../platform/storage/paths.ts";
import { safeRealpath } from "../resources/paths.ts";

const resourceExists = (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined;

function isSkillsPlaceholder(skills: string): boolean {
	return lstatSync(skills).isDirectory() && readdirSync(skills).length === 0;
}

/** Pi 要求信任的资源。宿主 SSH 会话目录中的空 skills 是历史占位目录。 */
export function hasRemoteSessionResources(cwd: string, side: "host" | "worker"): boolean {
	if (side === "worker" && !statSync(cwd).isDirectory()) throw new Error(`Not a workspace directory: ${cwd}`);
	const root = realpathSync(cwd);
	const pi = path.join(root, ".pi");
	if (["configs/session.jsonc", "configs/resources.jsonc", "configs/model.jsonc", "configs/tools.jsonc", "mcp.json", "prompts", "themes", "SYSTEM.md", "APPEND_SYSTEM.md"].some(name => resourceExists(path.join(pi, name)))) return true;
	const skills = path.join(pi, "skills");
	if (resourceExists(skills) && (side === "worker" || !isSkillsPlaceholder(skills))) return true;
	const home = homedir();
	const userHome = safeRealpath(home) ?? home;
	for (const dir of ancestorDirectories(root)) {
		if (path.relative(dir, userHome) !== "" && resourceExists(path.join(dir, ".agents/skills"))) return true;
	}
	return false;
}
