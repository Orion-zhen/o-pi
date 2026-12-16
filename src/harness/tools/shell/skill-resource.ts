import { relativePathWithin } from "../../workspace/filesystem/kernel/access-policy.ts";
import { isNativeError } from "../../workspace/filesystem/kernel/native-error.ts";
import { parseSkillPath } from "../../context/skills/resources.ts";
import type { SkillLoadEntry } from "../../context/skills/types.ts";
import type { WorkspaceSite } from "../../workspace/site.ts";

export interface ShellSkillSite extends Pick<WorkspaceSite, "paths" | "realpathExisting"> {
	denial(remoteWorkspace: string | undefined, isTrusted: () => boolean): string | undefined;
}

export interface SkillResourceError {
	kind: "error";
	code: "invalid-locator" | "access-denied";
	message: string;
	path: string;
}

export function invalidSkillPath(path: string, message: string): SkillResourceError {
	return { kind: "error", code: "invalid-locator", message, path };
}

function denied(path: string, message: string): SkillResourceError {
	return { kind: "error", code: "access-denied", message, path };
}

/** Shell 只能使用当前文件系统中已存在的技能资源。 */
export async function resolveShellSkillResource(
	path: string, loads: ReadonlyMap<string, SkillLoadEntry>, site: ShellSkillSite, isTrusted: () => boolean, signal?: AbortSignal,
): Promise<{ kind: "skill"; filePath: string } | SkillResourceError> {
	const parsed = parseSkillPath(path);
	if (parsed.kind === "error") return invalidSkillPath(path, parsed.message);
	const skill = loads.get(parsed.skillName);
	if (!skill) return denied(path, `Skill "${parsed.skillName}" is not loaded on this branch.`);
	const reason = site.denial(skill.remoteWorkspace, isTrusted);
	if (reason) return denied(path, reason);

	try {
		const target = await site.realpathExisting(site.paths.join(skill.root, parsed.relativePath), signal);
		signal?.throwIfAborted();
		if (relativePathWithin(skill.root, target, site.paths) === undefined) return denied(path, "Skill resource escapes its skill root.");
		return { kind: "skill", filePath: target };
	} catch (error) {
		if (isNativeError(error, "not-found") || isNativeError(error, "not-directory")) return invalidSkillPath(path, "Skill resource does not exist.");
		if (isNativeError(error, "invalid-path")) return invalidSkillPath(path, "Invalid skill resource path.");
		if (isNativeError(error, "access-denied")) return denied(path, "Skill resource cannot be accessed.");
		throw error;
	}
}
