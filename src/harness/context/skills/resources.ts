import { isValidMountSegment, normalizeMountRoot } from "../../workspace/filesystem/kernel/access-policy.ts";
import { isValidSkillName } from "./frontmatter.ts";

export interface SkillPath {
	kind: "skill";
	logicalPath: string;
	skillName: string;
	relativePath: string;
}

export function parseSkillPath(input: string): SkillPath | { kind: "error"; message: string } {
	const logicalPath = normalizeMountRoot(input);
	const [skillName, ...segments] = logicalPath.slice("skill://".length).split("/");
	if (!skillName || !isValidSkillName(skillName)) {
		return { kind: "error", message: "Expected skill://<skill-name>[/<relative-path>]." };
	}
	if (!segments.every(isValidMountSegment)) {
		return { kind: "error", message: "Skill resource path contains a forbidden segment." };
	}
	return { kind: "skill", logicalPath, skillName, relativePath: segments.join("/") };
}
