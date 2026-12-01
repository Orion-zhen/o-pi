import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { ExtensionContext, Skill, SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import { parseSkillFile } from "./frontmatter.ts";
import type { IndexedSkill, ProjectSkillIndex, SkillCandidate } from "./types.ts";

type TrustContext = Pick<ExtensionContext, "isProjectTrusted">;

const localSource: SkillCandidate["source"] = {
	async readOriginal(file) {
		const target = await realpath(file);
		return { path: target, root: path.dirname(target), fallbackName: path.basename(path.dirname(file)), content: await readFile(target, "utf8") };
	},
};

export function selectSkills<T extends SkillCandidate>(local: T[], ctx: TrustContext, project?: ProjectSkillIndex) {
	return project?.select(local, ctx.isProjectTrusted()) ?? local;
}

/** Pi 已按名称选定本机技能。命令只提供加载原件所需的信息。 */
export function commandSkills(commands: readonly SlashCommandInfo[], ctx: TrustContext, project?: ProjectSkillIndex) {
	const local = commands.filter(command => command.source === "skill").map(({ name, sourceInfo }) => ({
		name: name.slice("skill:".length), path: sourceInfo.path, scope: sourceInfo.scope, source: localSource,
	}));
	return selectSkills(local, ctx, project);
}

export function indexedSkills(skills: readonly Skill[]): IndexedSkill[] {
	return skills.map(({ name, description, disableModelInvocation, filePath, sourceInfo }) => ({
		name, description, disableModelInvocation, path: filePath, scope: sourceInfo.scope, source: localSource,
	}));
}

export function collectModelInvocableSkillIndex(skills: readonly Skill[], ctx: TrustContext, project?: ProjectSkillIndex) {
	return selectSkills(indexedSkills(skills), ctx, project).filter(skill => !skill.disableModelInvocation)
		.map(({ name, description }) => ({ name, description }));
}

export async function loadSkill(candidate: SkillCandidate) {
	const { path, root, fallbackName, content } = await candidate.source.readOriginal(candidate.path);
	const { name, body, disableModelInvocation } = parseSkillFile(content, fallbackName);
	if (name !== candidate.name) throw new Error(`skill frontmatter name "${name}" does not match discovered name "${candidate.name}".`);
	return { body, disableModelInvocation, path, root, contentHash: createHash("sha256").update(content).digest("hex") };
}
