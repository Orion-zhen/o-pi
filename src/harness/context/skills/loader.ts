import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { parseSkillFile } from "./frontmatter.ts";
import { SkillLoadError, type IndexedSkill } from "./types.ts";

export const localSource: IndexedSkill["source"] = {
	async readOriginal(file) {
		const target = await realpath(file);
		return { path: target, root: path.dirname(target), fallbackName: path.basename(path.dirname(file)), content: await readFile(target, "utf8") };
	},
};

export async function loadSkill(candidate: IndexedSkill) {
	const { path, root, fallbackName, content } = await candidate.source.readOriginal(candidate.path).catch((error: Error) => {
		throw new SkillLoadError("SKILL_INVALID", error.message);
	});
	const { name, body, disableModelInvocation } = parseSkillFile(content, fallbackName);
	if (name !== candidate.name) throw new SkillLoadError("SKILL_INVALID", `skill frontmatter name "${name}" does not match discovered name "${candidate.name}".`);
	return { body, disableModelInvocation, path, root, contentHash: createHash("sha256").update(content).digest("hex") };
}
