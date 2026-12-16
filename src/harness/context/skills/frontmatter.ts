import { basename, dirname } from "node:path";
import type { SourceInfo } from "../../workspace/resources/source.ts";
import type { Skill } from "./types.ts";
import { parseFrontmatter } from "../../workspace/resources/frontmatter.ts";

export class SkillFrontmatterError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SkillFrontmatterError";
	}
}

export function parseSkillFile(raw: string, fallbackName: string) {
	const { frontmatter, body } = parseSkillFrontmatter(raw);
	const name = stringField(frontmatter, "name") ?? fallbackName;
	const description = stringField(frontmatter, "description");

	if (!isValidSkillName(name)) {
		throw new SkillFrontmatterError("skill name must be 1-64 lowercase alphanumeric/hyphen characters without edge or repeated hyphens.");
	}
	if (description === undefined || description.trim().length === 0) {
		throw new SkillFrontmatterError("skill description is required.");
	}
	if (description.length > 1024) throw new SkillFrontmatterError("skill description must be 1-1024 characters.");
	return { name, description, body, disableModelInvocation: frontmatter["disable-model-invocation"] === true };
}

function parseSkillFrontmatter(raw: string) {
	try {
		return parseFrontmatter(raw);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new SkillFrontmatterError(`failed to parse skill frontmatter: ${message}`);
	}
}

function stringField(fields: Record<string, unknown>, key: string): string | undefined {
	const value = fields[key];
	return typeof value === "string" ? value : undefined;
}

function nameIssues(name: string) {
	const issues: string[] = [];
	if (name.length > 64) issues.push(`name exceeds 64 characters (${name.length})`);
	if (!/^[a-z0-9-]+$/.test(name)) issues.push("name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)");
	if (name.startsWith("-") || name.endsWith("-")) issues.push("name must not start or end with a hyphen");
	if (name.includes("--")) issues.push("name must not contain consecutive hyphens");
	return issues;
}

export function isValidSkillName(name: string): boolean {
	return nameIssues(name).length === 0;
}

/** 本机发现阶段保留带警告的技能，实际披露时再严格校验原件。 */
export function localSkill(source: SourceInfo, fields: Record<string, unknown>, warn: (message: string) => void): Skill | undefined {
	const description = stringField(fields, "description");
	const name = stringField(fields, "name") || basename(dirname(source.path));
	if (!description?.trim()) {
		if (basename(source.path) === "SKILL.md") {
			warn("description is required");
			nameIssues(name).forEach(warn);
		}
		return;
	}
	if (description.length > 1024) warn(`description exceeds 1024 characters (${description.length})`);
	nameIssues(name).forEach(warn);
	return {
		...source,
		name: copyString(name),
		description: copyString(description),
		disableModelInvocation: fields["disable-model-invocation"] === true,
	};
}

// YAML 字符串可能引用整个 Markdown 文件。索引只保留独立的名称和描述。
function copyString(value: string) {
	return Buffer.from(value, "utf16le").toString("utf16le");
}
