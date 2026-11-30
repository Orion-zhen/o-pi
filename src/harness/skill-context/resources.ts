import type { WorkspaceSite } from "../workspace/site.ts";
import { isValidMountSegment, normalizeMountRoot, relativePathWithin } from "../filesystem/kernel/access-policy.ts";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { isValidSkillName } from "./frontmatter.ts";
import type { SkillLoadEntry } from "./types.ts";

export interface SkillSite extends Pick<WorkspaceSite, "paths" | "realpathExisting"> {
	denial(source: string | undefined, isTrusted: () => boolean): string | undefined;
}

export interface SkillPath {
	kind: "skill";
	logicalPath: string;
	skillName: string;
	relativePath: string;
}

export interface SkillResourceError {
	kind: "error";
	code: "invalid-locator" | "access-denied";
	message: string;
	path: string;
}

/** 将已加载技能中的逻辑资源地址解析为受根目录约束的真实路径。 */
export async function resolveSkillResourceLocator(
	inputPath: string,
	loads: ReadonlyMap<string, SkillLoadEntry>,
	site: SkillSite,
	isTrusted: () => boolean,
	signal?: AbortSignal,
): Promise<{ kind: "skill"; filePath: string } | SkillResourceError> {
	const parsed = parseSkillPath(inputPath);
	if (parsed.kind === "error") return parsed;
	const loaded = loads.get(parsed.skillName);
	if (loaded === undefined) return denied(inputPath, `Skill "${parsed.skillName}" is not loaded on this branch.`);

	const reason = site.denial(loaded.sourceId, isTrusted);
	if (reason) return denied(inputPath, reason);
	const { paths } = site;
	const pathname = paths.join(loaded.root, parsed.relativePath);
	try {
		const target = await site.realpathExisting(pathname, signal);
		signal?.throwIfAborted();
		if (relativePathWithin(loaded.root, target, paths) === undefined) return denied(inputPath, "Skill resource escapes its skill root.");
		return { kind: "skill", filePath: target };
	} catch (error) {
		if (isNativeError(error, "not-found") || isNativeError(error, "not-directory")) return invalid(inputPath, "Skill resource does not exist.");
		if (isNativeError(error, "invalid-path")) return invalid(inputPath, "Invalid skill resource path.");
		if (isNativeError(error, "access-denied")) return denied(inputPath, "Skill resource cannot be accessed.");
		throw error;
	}
}

export function parseSkillPath(input: string): SkillPath | SkillResourceError {
	if (!input.startsWith("skill://")) {
		return invalid(input, "Invalid skill locator syntax.");
	}
	const logicalPath = normalizeMountRoot(input);
	const [skillName, ...segments] = logicalPath.slice("skill://".length).split("/");
	if (skillName === undefined || !isValidSkillName(skillName)) {
		return invalid(input, "Expected skill://<skill-name>[/<relative-path>].");
	}
	if (!segments.every(isValidMountSegment)) {
		return invalid(input, "Skill resource path contains a forbidden segment.");
	}
	return { kind: "skill", logicalPath, skillName, relativePath: segments.join("/") };
}

function invalid(inputPath: string, message: string): SkillResourceError {
	return { kind: "error", code: "invalid-locator", message, path: inputPath };
}

function denied(inputPath: string, message: string): SkillResourceError {
	return { kind: "error", code: "access-denied", message, path: inputPath };
}
