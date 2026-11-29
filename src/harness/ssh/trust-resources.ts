import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { findAncestorDirectory, projectAgentsDir, remoteFileToolsConfigPath, remoteResourceDirs, safeRealpath } from "../resource-paths.ts";

const exists = (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined;

function isSkillsPlaceholder(skills: string): boolean {
	return lstatSync(skills).isDirectory() && readdirSync(skills).length === 0;
}

/** Pi 要求信任的资源。宿主 SSH 会话目录中的空 skills 只是 CLI 占位，不是技能。 */
function hasPiResources(cwd: string, sessionDir: boolean): boolean {
	const root = realpathSync(cwd);
	const pi = path.join(root, ".pi");
	if (["settings.json", "mcp.json", "extensions", "prompts", "themes", "SYSTEM.md", "APPEND_SYSTEM.md"].some(name => exists(path.join(pi, name)))) return true;
	const skills = path.join(pi, "skills");
	if (exists(skills) && (!sessionDir || !isSkillsPlaceholder(skills))) return true;
	const home = homedir();
	const userHome = safeRealpath(home) ?? home;
	for (let dir = root; ; dir = path.dirname(dir)) {
		if (path.relative(dir, userHome) !== "" && exists(path.join(dir, ".agents/skills"))) return true;
		if (path.dirname(dir) === dir) return false;
	}
}

export function hasSshSessionResources(dir: string) { return hasPiResources(dir, true); }

/** SDK 只检查宿主 cwd，用空目录标记远端有受保护资源。 */
export async function syncSshTrustResources(dir: string, required: boolean): Promise<void> {
	const skills = path.join(dir, ".pi", "skills");
	if (required) {
		if (!exists(skills)) await mkdir(skills, { recursive: true, mode: 0o700 });
		return;
	}
	try {
		if (isSkillsPlaceholder(skills)) await rmdir(skills);
	} catch (error) {
		if (!(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTEMPTY"))) throw error;
	}
}

export async function hasRemoteTrustResources(root: string): Promise<boolean> {
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${root}`);
	if (hasPiResources(root, false)) return true;
	const fs = new NodeNativeFileSystem();
	const { skills, prompts } = await remoteResourceDirs(root, fs, path);
	if (skills.some(exists) || prompts.some(exists)) return true;
	if (await findAncestorDirectory(root, projectAgentsDir, fs, path)) return true;
	const config = await remoteFileToolsConfigPath(root, fs, path);
	return config !== undefined && exists(config);
}
