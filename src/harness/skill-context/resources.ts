import { realpath } from "node:fs/promises";
import path from "node:path";
import type { FilesystemPathAccess } from "../filesystem/contracts/access.ts";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { isValidSkillName } from "./frontmatter.ts";
import type { SkillLoadEntry } from "./types.ts";

export interface RemoteSkillSite {
	readonly paths: typeof path;
	readonly projectId: string | undefined;
	realpathExisting(path: string, signal?: AbortSignal): Promise<string>;
}

export interface SkillPath {
	kind: "skill";
	logicalPath: string;
	skillName: string;
	relativePath: string;
}

export interface SkillResourceResolution extends SkillPath {
	filePath: string;
}

export interface SkillResourceError {
	kind: "error";
	code: "invalid-locator" | "access-denied";
	message: string;
	path: string;
}

/** 构建文件系统调用所需的已加载技能挂载。 */
export function buildSkillFilesystemAccess(
	loads: ReadonlyMap<string, SkillLoadEntry>,
): FilesystemPathAccess {
	const mounts = [...loads.values()].filter(skill => skill.remoteWorkspace === undefined).map((skill) => ({
		logicalRoot: `skill://${skill.name}`,
		nativeRoot: path.resolve(skill.root),
	}));
	return {
		mounts,
		managedSchemes: ["skill"],
	};
}

/** 将已加载技能中的逻辑资源地址解析为受根目录约束的真实路径。 */
export async function resolveSkillResourceLocator(
	inputPath: string,
	loads: ReadonlyMap<string, SkillLoadEntry>,
	remote?: RemoteSkillSite,
	signal?: AbortSignal,
): Promise<SkillResourceResolution | SkillResourceError> {
	const parsed = parseSkillPath(inputPath);
	if (parsed.kind === "error") return parsed;
	const loaded = loads.get(parsed.skillName);
	if (loaded === undefined) return denied(inputPath, `Skill "${parsed.skillName}" is not loaded on this branch.`);

	if (remote) {
		if (loaded.remoteWorkspace === undefined) return denied(inputPath, "Remote shell cannot access local host skills. Use file tools instead.");
		if (loaded.remoteWorkspace !== remote.projectId) return denied(inputPath, "Skill is not authorized in this workspace.");
	} else if (loaded.remoteWorkspace !== undefined) return denied(inputPath, "Remote skills are not available in the local shell.");
	const paths = remote?.paths ?? path;
	const pathname = paths.join(loaded.root, parsed.relativePath);
	try {
		const target = remote ? await remote.realpathExisting(pathname, signal) : await realpath(pathname);
		signal?.throwIfAborted();
		const relative = paths.relative(loaded.root, target);
		if (relative === ".." || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) return denied(inputPath, "Skill resource escapes its skill root.");
		return { ...parsed, filePath: target };
	} catch (error) {
		if (isNativeError(error, "not-found") || isNativeError(error, "not-directory")) return invalid(inputPath, "Skill resource does not exist.");
		if (isNativeError(error, "invalid-path")) return invalid(inputPath, "Invalid skill resource path.");
		if (isNativeError(error, "access-denied")) return denied(inputPath, "Skill resource cannot be accessed.");
		throw error;
	}
}

export function parseSkillPath(input: string): SkillPath | SkillResourceError {
	if (!input.startsWith("skill://") || input.includes("\0") || input.includes("\\")
		|| input.includes("?") || input.includes("#") || input.includes("%")) {
		return invalid(input, "Invalid skill locator syntax.");
	}
	const segments = input.slice("skill://".length).split("/");
	const skillName = segments.shift();
	if (skillName === undefined || !isValidSkillName(skillName)) {
		return invalid(input, "Expected skill://<skill-name>[/<relative-path>].");
	}
	if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
		return invalid(input, "Skill resource path contains a forbidden segment.");
	}
	return { kind: "skill", logicalPath: input, skillName, relativePath: segments.join("/") };
}

function invalid(inputPath: string, message: string): SkillResourceError {
	return { kind: "error", code: "invalid-locator", message, path: inputPath };
}

function denied(inputPath: string, message: string): SkillResourceError {
	return { kind: "error", code: "access-denied", message, path: inputPath };
}
