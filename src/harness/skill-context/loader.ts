import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { loadSkillsFromDir, type Skill, type SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import type { RemoteProjectSkills } from "./remote-project.ts";
import { parseSkillFile } from "./frontmatter.ts";
import type { LoadedSkill, SkillCandidate } from "./types.ts";

/** 合并 SDK 发现结果和受信任的项目技能。同名时优先项目原件，暂存的命令索引不能加载。 */
export function collectSkillCandidates(
	sources: readonly Skill[] | readonly SlashCommandInfo[], project?: RemoteProjectSkills, trusted = false,
): SkillCandidate[] {
	const selected = new Map<string, SkillCandidate>();
	if (project && trusted) {
		for (const skill of project.candidates) selected.set(skill.name, skill);
	}
	for (const source of sources) {
		const candidate = candidateFromSource(source);
		if (!candidate || project?.isIndexFile(candidate.path)) continue;
		const existing = selected.get(candidate.name);
		if (!existing || existing.scope === "user" && candidate.scope === "project") selected.set(candidate.name, candidate);
	}
	return [...selected.values()];
}

const localSkillSource: SkillCandidate["source"] = {
	async readOriginal(file) {
		const target = await realpath(file);
		return { path: target, root: path.dirname(target), content: await readFile(target, "utf8") };
	},
};

/** 从技能所在的文件系统读取正文并校验发现时记录的名称。 */
export async function loadSkill(candidate: SkillCandidate): Promise<LoadedSkill> {
	const { path: skillPath, root, content: raw } = await candidate.source.readOriginal(candidate.path);
	const parsed = parseSkillFile(raw, candidate.name);
	if (parsed.name !== candidate.name) {
		throw new Error(`skill frontmatter name "${parsed.name}" does not match discovered name "${candidate.name}".`);
	}
	return {
		name: parsed.name,
		description: parsed.description,
		path: skillPath,
		root,
		body: parsed.body,
		disableModelInvocation: parsed.disableModelInvocation,
		contentHash: createHash("sha256").update(raw).digest("hex"),
		scope: candidate.scope,
	};
}

/** 使用 Pi 已解析的字段生成模型可调用索引，不再次读取 SKILL.md。 */
export function collectModelInvocableSkillIndex(
	skills: readonly Skill[], project?: RemoteProjectSkills, trusted = false,
): Array<Pick<LoadedSkill, "name" | "description">> {
	return collectSkillCandidates(skills, project, trusted)
		.filter((candidate): candidate is SkillCandidate & { description: string } => (
			candidate.disableModelInvocation === false && candidate.description !== undefined
		))
		.map((candidate) => ({ name: candidate.name, description: candidate.description }));
}

/** 命令元数据不含 disableModelInvocation，按目录读取一次完整技能元数据。 */
export function collectSkillSummary(commands: SlashCommandInfo[]): { totalCount: number; modelInvocableCount: number } | undefined {
	const candidates = collectSkillCandidates(commands);
	if (candidates.length === 0) return undefined;
	const directories = new Map<string, SkillCandidate["scope"]>();
	for (const candidate of candidates) directories.set(path.dirname(candidate.path), candidate.scope);
	const invocablePaths = new Set<string>();
	for (const [dir, source] of directories) {
		for (const skill of loadSkillsFromDir({ dir, source }).skills) {
			if (!skill.disableModelInvocation) invocablePaths.add(path.resolve(skill.filePath));
		}
	}
	return {
		totalCount: candidates.length,
		modelInvocableCount: candidates.filter((candidate) => invocablePaths.has(path.resolve(candidate.path))).length,
	};
}

function candidateFromSource(source: Skill | SlashCommandInfo): SkillCandidate | undefined {
	if ("filePath" in source) return {
		source: localSkillSource,
		name: source.name,
		path: source.filePath,
		description: source.description,
		disableModelInvocation: source.disableModelInvocation,
		scope: source.sourceInfo.scope,
	};
	if (source.source !== "skill") return undefined;
	const filePath = source.sourceInfo.path;
	const rawName = source.name.slice("skill:".length);
	if (rawName.length === 0 || filePath.length === 0) return undefined;
	return {
		source: localSkillSource,
		name: rawName,
		path: filePath,
		...(source.description !== undefined ? { description: source.description } : {}),
		scope: source.sourceInfo.scope,
	};
}
